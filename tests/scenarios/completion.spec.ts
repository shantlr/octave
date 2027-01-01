import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Locator, Page } from "@playwright/test";
import { defaultDelivery, emptyBrief, readDocument, renderBrief, type AgentSelection, type Implementation, type MergeMethod, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { FakeClaude } from "../../packages/agent-acp/test/steering/fake-claude.ts";
import { createRepository, git, write } from "../../packages/core/test/support/repository.ts";
import { expect as baseExpect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { expectBannerAligned } from "../support/banner.ts";
import { choose, field } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { expectNear } from "../support/near.ts";
import { openPane, paneSettled } from "../support/right-pane.ts";

/** A review looks at Git less often when that is slow, so on a busy computer it takes a while to notice something. */
const expect = baseExpect.configure({ timeout: 40_000 });

/** Real repositories that the test makes itself, and agents that the test plays. No model, network or credential. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
type Window = { octave: OctaveBridge };

const implementationOf = async (octave: Instance): Promise<Implementation> => (await octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace())).implementations.at(-1)!;
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const completion = (page: Page) => page.getByRole("region", { name: "Completion" });
/** What a merge leaves beside the messages. The review is still closing at first, and has a region with the same name. */
const outcome = (page: Page) => page.getByRole("main").getByRole("region", { name: "Completion" });
const tree = (page: Page) => page.getByRole("navigation", { name: "Changed files" });
const shot = async (page: Page, name: string) => {
  if (process.env["OCTAVE_SCREENSHOTS"]) await page.screenshot({ path: join(process.env["OCTAVE_SCREENSHOTS"], `${name}.png`), animations: "disabled" });
};
const head = (root: string, ref = "HEAD") => git(root, "rev-parse", ref).trim();
const worktrees = (root: string) => git(root, "worktree", "list", "--porcelain").match(/^worktree /gm)!.length;

function createShop(lab: Lab) {
  const root = createRepository(join(lab.root, "shop"), { "src/price.ts": "export const price = 1;\n", "src/name.ts": "export const name = \"Shop\";\n", ".gitignore": ".env\nnode_modules/\ntest-reports/\n" });
  git(root, "config", "user.name", "Person");
  git(root, "config", "user.email", "person@example.com");
  return root;
}

function commit(folder: string, files: Record<string, string>, message = "Change") {
  write(folder, files);
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", message);
  return head(folder);
}

/** Most tests here are about the merge itself, so they keep all commits. New repositories squash. */
async function open(lab: Lab, agents: StandInAgents, repository?: string, method: MergeMethod = "merge") {
  const octave = await lab.open("completion", { agents: agents.access });
  const stop = button(octave.page, "Stop");
  if (await stop.isVisible()) await stop.click();
  if (repository) await octave.app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] })), repository);
  await octave.page.evaluate(async ([projectId, agent, path, delivery]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.saveDefaultAgent(agent);
    if (!path) return;
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId, [path]);
    if (delivery) await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, delivery);
  }, [fixtureIds.octave, claudeCode, repository ?? null, method === defaultDelivery.method ? null : { ...defaultDelivery, method }] as const);
  await expect.poll(() => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace().then(({ catalog }) => catalog.backends.filter(({ kind, availability }) => kind === "live" && availability.status === "available").length)), { timeout: 15_000 }).toBe(2);
  return octave;
}

// Allow worktree preparation to finish before starting the stand-in's message deadline.
async function startImplementation(page: Instance["page"]) {
  await button(page, "Start").click();
  await expect(button(page, "Stop")).toBeVisible({ timeout: 30_000 });
}

/** Plays the agent for one message. */
async function work(agents: StandInAgents, end: Parameters<StandInAgents["claude"]>[0], edit: (folder: string, claude: FakeClaude) => void | Promise<unknown>) {
  const claude = await agents.claude(end);
  const message = await claude.message(1);
  claude.takes(message);
  claude.init();
  await edit(claude.folder, claude);
  claude.says("Done.");
  claude.result([message], 200);
  claude.idle();
  return { text: message.text, folder: claude.folder };
}

async function openQuickFix({ page }: Instance, goal: string) {
  await button(page, "Octave menu").click();
  await button(page, "Quick fix…").click();
  await page.getByRole("dialog", { name: "Quick fix" }).getByRole("textbox", { name: "Goal" }).fill(goal);
}

/** It stands beside the discussion, in the same window. */
async function openReview({ page }: Instance) {
  await button(page, "Review").click();
  await completion(page).waitFor();
  return page;
}

const submitKeys = process.platform === "darwin" ? "Meta+Enter" : "Control+Enter";

const reviewKeys = "ControlOrMeta+Shift+D";

async function reopenReview(octave: Instance) {
  const { page, message } = octave;
  const pane = page.locator(".review-pane");
  await page.keyboard.press(reviewKeys);
  await expect(pane).toHaveCount(0);
  await message.focus();
  await page.keyboard.press(reviewKeys);
  await expect(pane).toBeFocused();
}

async function trackReviewKeys(page: Page) {
  await page.evaluate(`window.presses = [];
    document.addEventListener("octave:picker-pressed", () => presses.push("picker"), true);
    document.addEventListener("click", ({ target, detail }) => {
      const button = target.closest("[data-shortcut]");
      if (button && !detail) presses.push(button.dataset.shortcut);
    }, true)`);
  return () => page.evaluate<string[]>("presses.splice(0)");
}

test("keyboard Review takes focus while loading and when empty, without taking it back", async ({ lab, agents }) => {
  const octave = await open(lab, agents, createShop(lab));
  const { page, message } = octave;
  await openQuickFix(octave, "Check the price");
  await startImplementation(page);
  await work(agents, "Check the price", () => {});
  await expect(octave.reply.last()).toHaveText("Done.");
  const gate = await holdAnswers(octave);
  await gate.set(["review.files"]);
  const pane = page.locator(".review-pane");
  const empty = pane.getByText("No changes", { exact: true });
  await message.fill("Keep this draft");
  await expect(message).toBeFocused();
  await page.keyboard.press(reviewKeys);
  await expect(pane).toBeFocused({ timeout: 5000 });
  await expect.poll(() => gate.waiting("review.files")).toBeGreaterThan(0);
  await expect(pane.getByRole("status", { name: "Loading review" })).toBeVisible();
  await octave.screenshot("review-keyboard-loading");
  const presses = await trackReviewKeys(page);
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await page.keyboard.press("ControlOrMeta+Shift+M");
  expect(await presses()).toEqual([]);
  await expect(pane).toBeFocused();
  await message.focus();
  await gate.set([]);
  await expect(empty).toBeVisible();
  await expect(message).toBeFocused();
  await page.keyboard.press(reviewKeys);
  await expect(pane).toHaveCount(0);
  await page.keyboard.press(reviewKeys);
  await expect(empty).toBeVisible();
  await expect(pane).toBeFocused();
  await expect(message).toHaveValue("Keep this draft");
  await octave.screenshot("review-keyboard-empty");
});

test("resize the review, cancel, then commit and merge the first edits", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const root = createShop(lab);
  const start = head(root);
  const octave = await open(lab, agents, root);
  await openQuickFix(octave, "Raise the price");
  await startImplementation(octave.page);
  const { folder } = await work(agents, "Raise the price", (checkout) => write(checkout, { "src/price.ts": "export const price = 2;\n" }));
  await expect(octave.reply.last()).toHaveText("Done.");
  const page = await openReview(octave);
  const divider = page.getByRole("separator", { name: "Resize review" });
  const pane = page.locator(".review-pane");
  const width = (await pane.boundingBox())!.width;
  const { x, y } = (await divider.boundingBox())!;
  await page.mouse.move(x, y + 100);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 100);
  await page.mouse.up();
  await expect.poll(async () => (await pane.boundingBox())!.width).toBeLessThan(width - 40);
  const smaller = (await pane.boundingBox())!.width;
  await divider.press("ArrowLeft");
  await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(smaller + 5);
  await button(page, "Direct local merge").click();
  const merge = button(page, "Merge into main");
  await expect(merge).toBeEnabled();
  // The button that was clicked is gone, and the review still has the focus.
  await expect(pane).toBeFocused();
  await reopenReview(octave);
  await expect(merge).toBeEnabled();
  const presses = await trackReviewKeys(page);
  await page.keyboard.press("ControlOrMeta+Shift+M");
  expect(await presses()).toEqual(["M"]);
  const dialog = page.getByRole("dialog", { name: "Commit and merge" });
  await expect(button(dialog, "Includes 1 uncommitted file")).toHaveAttribute("aria-expanded", "false");
  await expect(button(page, "Cancel")).toBeFocused();
  await expect(button(dialog, "Commit and merge")).toHaveAttribute("aria-keyshortcuts", submitKeys);
  await octave.screenshot("commit-and-merge");
  await button(page, "Cancel").click();
  // The keys that are still down from before the dialog do not confirm it.
  await page.keyboard.down("ControlOrMeta");
  await page.keyboard.down("Enter");
  await merge.click();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.up("ControlOrMeta");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(head(folder)).toBe(start);
  expect(head(root)).toBe(start);
  expect(git(folder, "diff", "--cached", "--name-only")).toBe("");

  git(folder, "add", "src/price.ts");
  write(folder, { "src/price.ts": "export const price = 1;\n" });
  await expect(completion(page)).toContainText("would discard staged changes");
  await expect(merge).toBeDisabled();
  expect(git(folder, "show", ":src/price.ts")).toContain("price = 2");
  write(folder, { "src/price.ts": "export const price = 3;\n" });
  await merge.click();
  await expect(button(dialog, "Commit and merge")).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(dialog).toBeVisible();
  expect(head(folder)).toBe(start);
  const consent = dialog.getByRole("checkbox", { name: /Use the working copies/ });
  await octave.screenshot("mixed-edits-required");
  await consent.check();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(outcome(page)).toContainText("Merged into main");
  expect(git(root, "show", "HEAD:src/price.ts")).toContain("price = 3");
  await octave.quit();
});

test("from the settings of the repository to a merge, a clean folder and the next implementation", async ({ lab, agents }) => {
  test.setTimeout(300_000);
  const root = createShop(lab);
  git(root, "switch", "--quiet", "--create", "develop");
  const main = head(root, "main");
  const octave = await open(lab, agents, root);
  const { page } = octave;

  await test.step("the settings say where finished work goes", async () => {
    await button(page, "Octave menu").click();
    await button(page, "Project settings").click();
    await page.getByText("Merging · Ask each time").click();
    await choose(page, "Merging", "Direct local merge");
    await choose(page, "Local branch", "develop");
    const cleanup = page.getByRole("checkbox", { name: "Remove the worktree after a merge" });
    await expect(cleanup).toBeChecked();
    await page.getByText("Remove the worktree after a merge").click();
    await expect(cleanup).not.toBeChecked();
    await cleanup.press("Space");
    await expect(cleanup).toBeChecked();
    await cleanup.press("Space");
    await expect(cleanup).not.toBeChecked();
    await cleanup.scrollIntoViewIfNeeded();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await octave.screenshot("01-settings");
    await octave.row("Octave", "Agent diagnostics").click();
    await button(page, "Octave menu").click();
    await button(page, "Project settings").click();
    await page.getByText("Merges directly into develop").click();
    await expect(cleanup).not.toBeChecked();
    await cleanup.check();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  });

  await test.step("a new implementation starts there, and shows its destination before it starts", async () => {
    await octave.row("Octave", "Agent diagnostics").click();
    await button(page, "Discussion menu").click();
    await button(page, "Quick fix…").click();
    await page.getByRole("textbox", { name: "Goal" }).fill("Add a currency");
    await expect(field(page, "Start from")).toContainText("develop · ");
    await expect(field(page, "Merge into")).toHaveText("develop");
    await octave.screenshot("02-launch");
    await startImplementation(page);
  });
  const { folder } = await work(agents, "Add a currency", (checkout) => void commit(checkout, { "src/currency.ts": "export const currency = \"EUR\";\n" }));
  await expect(octave.reply.last()).toHaveText("Done.");
  const { branch } = await implementationOf(octave);

  const review = await openReview(octave);
  const mergeButton = button(review, "Merge into develop");
  await test.step("the agent can still be asked for exactly the edits on screen", async () => {
    await expect(completion(review)).toContainText("1 commit · 1 file");
    await expect(mergeButton).toBeEnabled();
    await expect(review.getByRole("checkbox", { name: "Remove the worktree after a merge" })).toBeChecked();
    await shot(review, "03-ready");
    write(folder, { "src/price.ts": "export const price = 2;\n" });
    await expect(completion(review)).toContainText("1 file with uncommitted changes");
    await expect(mergeButton).toBeEnabled();
    await shot(review, "04-uncommitted");
    await button(review, "1 file with uncommitted changes").click();
    await review.locator(".manual-path code").click();
    expect(await review.evaluate<string>("String(getSelection())")).toBe(folder);
    await button(review, "Ask agent to commit").click();
    const { text } = await work(agents, (received) => received.includes("Commit the listed changes on "), (checkout) => void commit(checkout, { "src/price.ts": "export const price = 2;\n" }));
    expect(text).toContain('- "src/price.ts"');
    await expect(completion(review)).toContainText("2 commits · 2 files");
    await expect(mergeButton).toBeEnabled();
  });

  commit(root, { "src/other.ts": "export {};\n" });
  const target = commit(root, { "src/more.ts": "export {};\n" });
  await test.step("the result is another comparison than the work since the launch", async () => {
    await expect(completion(review)).toContainText("develop advanced by 2 commits");
    await button(review, "Merge result").click();
    await expect(review.locator(".head")).toContainText(`into develop ${target.slice(0, 7)}`);
    await expect(tree(review).getByRole("button", { name: /^(currency|price)\.ts/ })).toHaveCount(2);
    await expect(tree(review).getByRole("button", { name: /other|more/ })).toHaveCount(0);
    await tree(review).getByRole("button", { name: /^price/ }).click();
    await expect(review.getByText("export const price = 2;")).toBeVisible();
    await expect(review.getByRole("checkbox", { name: /^Viewed / })).toHaveCount(0);
    await shot(review, "05-merge-result");
  });

  await test.step("edits of the person in the destination stop it, and stay", async () => {
    write(root, { "notes.txt": "mine\n" });
    await expect(completion(review)).toContainText("has a file with changes that are not committed. Commit or move them first.");
    await expect(mergeButton).toBeDisabled();
    await shot(review, "06-destination-dirty");
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("mine\n");
    expect(head(root)).toBe(target);
    rmSync(join(root, "notes.txt"));
    await expect(mergeButton).toBeEnabled();
  });

  await test.step("everything is in reach in the smallest window", async () => {
    await resize(octave, 760, 480);
    await expect(mergeButton).toBeInViewport({ ratio: 1 });
    expect(await review.evaluate<number>("document.documentElement.scrollWidth - innerWidth")).toBeLessThanOrEqual(0);
    await shot(review, "07-smallest-window");
    await resize(octave, 1340, 808);
  });

  await test.step("a double click merges once, and the worktree goes afterwards", async () => {
    const source = head(folder);
    await mergeButton.dblclick();
    await expect(outcome(review)).toContainText("The worktree was removed.");
    await expect(completion(review)).toContainText(`Merged into develop · ${head(root).slice(0, 7)}`);
    expect(git(root, "rev-list", "--parents", "-1", "develop").trim().split(" ").slice(1)).toEqual([target, source]);
    expect(git(root, "rev-list", "--count", "--merges", "develop").trim()).toBe("1");
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(root, "src/price.ts"), "utf8")).toBe("export const price = 2;\n");
    expect(existsSync(folder)).toBe(false);
    expect(worktrees(root)).toBe(1);
    expect(head(root, branch!)).toBe(source);
    expect(head(root, "main")).toBe(main);
    // What was merged stays readable without the worktree.
    await expect(tree(review).getByRole("button", { name: /^currency/ })).toBeVisible();
    await shot(review, "08-merged");
  });

  await test.step("the discussion says so, takes no more messages, and leads to the next implementation", async () => {
    await button(page, "Close review").click();
    // The conversation keeps growing until the pane has slid out.
    await expect(page.locator(".right-pane")).toHaveCount(0);
    await expect(outcome(page)).toContainText("Merged into develop");
    await expect(octave.row("Octave", "Agent diagnostics")).toContainText("Merged");
    const sessions = button(page, "Implementation sessions");
    await expect(sessions).toHaveAttribute("aria-expanded", "false");
    await sessions.click();
    await expect(octave.row("Octave", "Add a currency")).toContainText("Merged");
    await expect(page.locator(".composer")).toContainText("Start a new implementation to go on.");
    await octave.screenshot("09-discussion");
    await expectBannerAligned(octave, completion(page), "banner-merged");
    await button(page, "New implementation…").click();
    await expect(field(page, "Start from")).toContainText(`develop · ${head(root).slice(0, 7)}`);
    await page.keyboard.press("Escape");
  });
  await octave.quit();
});

test("a follow-up after the merge shows its agent at work, then the merge again", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const root = createShop(lab);
  const octave = await open(lab, agents, root);
  const { page } = octave;
  const parent = octave.row("Octave", "Agent diagnostics");
  const toggle = button(page, "Implementation sessions");
  // Saved on every run, into a folder that Git ignores.
  const sidebar = async (name: string) => {
    await page.mouse.move(500, 300);
    await page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/after-merge-${name}.png`, animations: "disabled" });
  };
  /** Each reply here has a Codex of its own, that goes on with the conversation. */
  const send = async (id: string, text: string) => {
    expect(await page.evaluate(([discussionId, submission, message]) =>
    (globalThis as unknown as Window).octave.submitMessage(discussionId, submission, message, { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" }), [fixtureIds.diagnostics, id, text] as const)).toMatchObject({ status: "accepted" });
    const codex = await agents.codex((received) => received.includes(text));
    const turn = await codex.started(1);
    codex.records(turn);
    return { codex, turnId: turn.turnId };
  };
  const expectWorking = async () => {
    const status = parent.locator('small[data-status="Working"]');
    await expect(status).toBeVisible();
    await expect(status).not.toHaveAttribute("aria-hidden", "true");
    await expect(status.locator(":scope > svg")).toBeVisible();
    await expect(status.getByRole("img", { name: "Codex", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(parent).not.toContainText("Merged");
  };
  const expectMerged = async () => {
    await expect(parent.locator('small[data-status="Merged"]')).toBeVisible();
    await expect(parent.locator('[data-status="Working"]')).toHaveCount(0);
  };

  await parent.click();
  await button(page, "Discussion menu").click();
  await button(page, "Quick fix…").click();
  await page.getByRole("textbox", { name: "Goal" }).fill("Add a currency");
  await startImplementation(page);
  await work(agents, "Add a currency", (checkout) => void commit(checkout, { "src/currency.ts": "export const currency = \"EUR\";\n" }));
  await expect(octave.reply.last()).toHaveText("Done.");
  await openReview(octave);
  await button(page, "Direct local merge").click();
  await button(page, "Merge into main").click();
  await expect(outcome(page)).toContainText("Merged into main");
  await button(page, "Close review").click();
  await expect(page.locator(".right-pane")).toHaveCount(0);
  await parent.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expectMerged();
  await sidebar("idle");

  const first = await send("follow-up", "What comes next?");
  await test.step("folded and unfolded", async () => {
    await expectWorking();
    await sidebar("folded");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expectWorking();
    await expect(octave.row("Octave", "Add a currency")).toContainText("Merged");
    await sidebar("unfolded");
    await toggle.click();
  });

  await test.step("a question comes first, and the reply goes on after the answer", async () => {
    const answer = first.codex.asks(first.turnId, "command");
    await expect(parent).toContainText("Question");
    await sidebar("question");
    await octave.permission.getByRole("button", { name: /^Allow once/ }).click();
    await answer;
    await expectWorking();
  });

  await test.step("a reply that was not read is new, and then the merge shows again", async () => {
    await octave.row("Octave", "Add a currency").evaluate((row) => (row as unknown as { click(): void }).click());
    first.codex.says(first.turnId, "Prices.");
    first.codex.completes(first.turnId);
    await expect(parent).toContainText("New");
    await sidebar("new");
    await parent.click();
    await expect(octave.reply.last()).toHaveText("Prices.");
    if (await toggle.getAttribute("aria-expanded") === "true") await toggle.click();
    await expectMerged();
  });

  await test.step("the same when the merged implementation is closed, and a failure stays visible", async () => {
    const { discussionId } = await implementationOf(octave);
    await page.evaluate((id) => (globalThis as unknown as Window).octave.closeDiscussion(id), discussionId);
    await expect(toggle).toHaveCount(0);
    await expectMerged();
    const second = await send("second", "And after that?");
    await expectWorking();
    await sidebar("closed");
    second.codex.says(second.turnId, "Names.");
    second.codex.completes(second.turnId);
    await expectMerged();
    await sidebar("closed-idle");
    const third = await send("third", "And then?");
    await expectWorking();
    third.codex.fails(third.turnId, "other");
    await expect(parent).toContainText("Failed");
    await sidebar("failed");
  });
  await octave.quit();
});

/** Saves a plan with these briefs, and approves and starts them without their screens, also in a window that opens later. */
test("an idea counts an implementation once its merge is confirmed", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const root = createShop(lab);
  const octave = await open(lab, agents, root);
  const { page } = octave;
  const ideas = page.getByRole("dialog", { name: "Ideas", exact: true });
  const counts = async (labels: string[]) => {
    await button(page, "Octave ideas").click();
    for (const place of [ideas.locator(".idea-row"), ideas.getByRole("region", { name: "Note", exact: true })]) {
      await expect(place.getByRole("img")).toHaveCount(labels.length);
      for (const label of labels) await expect(place.getByRole("img", { name: label, exact: true })).toBeVisible();
    }
  };
  await page.evaluate(async (projectId) => {
    const { ideas: bridge } = (globalThis as unknown as Window).octave;
    await bridge.save("idea-prices", projectId, "Show prices in euros\nAnd remember the choice.", null);
    await bridge.start("discussion-prices", projectId, ["idea-prices"]);
  }, fixtureIds.octave);
  await octave.row("Octave", "New discussion").click();
  await button(page, "Discussion menu").click();
  await button(page, "Quick fix…").click();
  await page.getByRole("textbox", { name: "Goal" }).fill("Add a currency");
  await startImplementation(page);
  await work(agents, "Add a currency", (checkout) => void commit(checkout, { "src/currency.ts": "export const currency = \"EUR\";\n" }));
  await expect(octave.reply.last()).toHaveText("Done.");
  await counts(["1 discussion"]);
  await page.keyboard.press("Escape");
  await expect(ideas).toHaveCount(0);
  await openReview(octave);
  await button(page, "Direct local merge").click();
  await button(page, "Merge into main").click();
  await expect(outcome(page)).toContainText("Merged into main");
  await counts(["1 discussion", "1 merged implementation"]);
  await page.screenshot({ path: "test-reports/screenshots/ideas-merged.png", animations: "disabled" });
  await ideas.getByRole("region", { name: "Note", exact: true }).getByRole("img", { name: "1 merged implementation" }).click();
  await expect(ideas).toBeVisible();
  await octave.quit();
});

async function planBriefs(current: () => Instance, id: string, root: string, briefs: [id: string, title: string][]) {
  const outcomes = briefs.map(([key, title]) => ({ id: key, title, document: `Support ${title}.`, requires: [], mockups: [] }));
  const data = () => current().page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
  expect((await current().page.evaluate(([id, brief]) => (globalThis as unknown as Window).octave.saveBrief(id, brief), [id, { ...emptyBrief, plan: { branch: "main", outcomes } }] as const)).status).toBe("accepted");
  return {
    async approve(index: number) {
      const { discussions, projects, decisions, briefs } = await data();
      const node = outcomes[index]!;
      const brief = readDocument({ ...emptyBrief, agentVersion: briefs[id]!.agentVersion, artifacts: [{ id: node.id, label: node.title, kind: "outcome", revision: null }] }, node.document)!;
      const markdown = renderBrief({ discussion: discussions.find((item) => item.id === id)!, projects, decisions, brief });
      expect(await current().page.evaluate(([id, revision, brief, markdown]) => (globalThis as unknown as Window).octave.briefs.approve(id, revision, brief, markdown), [id, node.id, brief, markdown] as const)).toEqual({ status: "accepted" });
    },
    async launch(index: number, setupCommand: string | null = null, launchId = `launch-${index}`) {
      const { repositories } = await data();
      expect((await current().page.evaluate((request) => (globalThis as unknown as Window).octave.implementations.launch(request),
        { launchId, source: { type: "brief" as const, revisionId: outcomes[index]!.id }, repositoryId: repositories[0]!.id, baseRef: "refs/heads/main", targetRef: "refs/heads/main", base: head(root), selection: claudeCode, setupCommand })).status).toBe("accepted");
    },
  };
}

test("an unfinished brief shows beside merged work, and closing its discussion asks first", async ({ lab, agents }) => {
  test.setTimeout(240_000);
  const root = createShop(lab);
  const octave = await open(lab, agents, root);
  const { page } = octave;
  const id = fixtureIds.diagnostics;
  await page.evaluate(async (delivery) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, delivery);
  }, { mode: "local", targetRef: "refs/heads/main", removesCheckout: false, method: "merge" } as const);
  const data = () => page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
  await page.evaluate(([id]) => (globalThis as unknown as Window).octave.renameDiscussion(id, "Coordinating briefs"), [id] as const);
  const { approve, launch } = await planBriefs(() => octave, id, root, [["dependencies", "Brief dependencies"], ["mockups", "Shared mockups"]]);
  const parent = octave.row("Octave", "Coordinating briefs");
  const child = (title: string) => page.locator(".sessions .discussion").filter({ hasText: title });
  const toggle = button(page, "Implementation sessions");
  const count = parent.getByRole("img", { name: "1 of 2 briefs merged", exact: true });
  const warning = page.getByRole("group", { name: "Close Coordinating briefs" });
  const closedCount = async () => (await data()).discussions.filter(({ closedAt }) => closedAt !== null).length;
  const more = parent.locator("..").locator(":scope > .session-more");
  const askToClose = async () => {
    await parent.hover();
    await more.click();
    await page.locator(".session-row .menu:popover-open").getByRole("button", { name: "Close", exact: true }).click();
  };
  const sidebar = async (name: string) => {
    await page.mouse.move(700, 300);
    await page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/unfinished-${name}.png`, animations: "disabled" });
  };
  const merge = async (title: string, file: string) => {
    // The checkout has to be ready before the deadline of the stand-in starts.
    await expect(child(title)).toContainText("Working");
    await work(agents, (received) => received.includes(`Support ${title}.`), (checkout) => void commit(checkout, { [file]: "export const done = true;\n" }));
    await child(title).click();
    await expect(octave.reply.last()).toHaveText("Done.");
    const { discussionId } = await implementationOf(octave);
    // The review has its own tests, and looks at Git only now and then on a busy computer.
    const token = () => page.evaluate(async (id) => {
      const answer = await (globalThis as unknown as Window).octave.completion.look(id);
      return answer.status === "found" && answer.look.status === "open" ? answer.look.preview.token : null;
    }, discussionId);
    await expect.poll(token).not.toBeNull();
    expect(await page.evaluate(([id, token]) => (globalThis as unknown as Window).octave.completion.merge(id, `merge-${id}`, token, false), [discussionId, (await token())!] as const)).toMatchObject({ status: "merged" });
    await parent.click();
  };

  // The width of the approved mockup.
  await page.evaluate(() => (globalThis as unknown as Window).octave.saveSidebarWidth(310));
  await page.reload();
  await parent.click();
  await approve(0);
  await launch(0);
  await expect(child("Brief dependencies")).toBeVisible();
  await expect(count).toHaveCount(0);
  await merge("Brief dependencies", "src/dependencies.ts");

  await test.step("the count shows folded and unfolded, and an approval changes nothing", async () => {
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(count).toHaveText("1/2");
    await expect(count).toHaveAttribute("title", "1 of 2 briefs merged");
    await expect(parent).toHaveAccessibleName(/Coordinating briefs 1 of 2 briefs merged/);
    await sidebar("folded");
    await toggle.click();
    await expect(page.locator(".draft-brief")).toHaveText("Shared mockupsNot started");
    // The draft belongs to the open group, so the gap comes after it.
    const group = page.locator(".discussion-list > li").filter({ has: page.locator(".draft-brief") });
    await expect.poll(async () => {
      const [draft, next] = [(await page.locator(".draft-brief").boundingBox())!, (await group.locator("xpath=following-sibling::li[1]").boundingBox())!];
      return next.y - draft.y - draft.height;
    }).toBeGreaterThan(2);
    await expect(child("Brief dependencies")).toContainText("Merged");
    await expect(count).toBeVisible();
    await sidebar("unfolded");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await approve(1);
    await expect(count).toHaveText("1/2");
  });

  const before = await closedCount();
  await test.step("the warning names the open brief, and nothing closes before the choice", async () => {
    await askToClose();
    await expect(warning).toContainText("1 open brief");
    await expect(warning).toContainText("“Shared mockups” hasn’t been handed off yet.");
    await expect(warning.getByRole("checkbox", { name: /Also close Brief dependencies/ })).toBeChecked();
    await expect(button(page, "Cancel")).toBeFocused();
    await expect(warning.getByRole("button", { name: "Close 2 sessions" })).toBeInViewport({ ratio: 1 });
    await sidebar("warning");
    await page.screenshot({ path: "test-reports/screenshots/unfinished-window.png", animations: "disabled" });
    await warning.getByRole("checkbox").uncheck();
    await expect(warning.getByRole("button", { name: "Close discussion only" })).toBeVisible();
    await button(page, "Cancel").click();
    await expect(warning).toHaveCount(0);
    await expect(more).toBeFocused();
    await askToClose();
    await page.keyboard.press("Escape");
    await expect(warning).toHaveCount(0);
    expect(await closedCount()).toBe(before);
  });

  await test.step("the menu beside the title asks in the sidebar too, also when the project is folded", async () => {
    await button(page, "Toggle Octave").click();
    await button(page, "Discussion menu").click();
    await button(page, "Close discussion").click();
    await expect(warning).toBeInViewport({ ratio: 1 });
    await expect(button(page, "Cancel")).toBeFocused();
    expect(await closedCount()).toBe(before);
    await button(page, "Cancel").click();
  });

  await test.step("the bulk close names the open brief", async () => {
    await parent.click({ modifiers: ["ControlOrMeta"] });
    await page.locator(".close-selected").click();
    const bulk = page.getByRole("dialog", { name: "Close selected sessions" });
    await expect(bulk).toContainText("“Shared mockups” hasn’t been handed off yet.");
    await expect.poll(() => bulk.evaluate((panel) => panel.getAnimations({ subtree: true }).length)).toBe(0);
    await page.screenshot({ path: "test-reports/screenshots/unfinished-bulk.png", animations: "disabled" });
    await bulk.getByRole("button", { name: "Cancel" }).click();
    await expect(bulk).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  await test.step("closing takes the checked sessions along, and Undo brings them back", async () => {
    // A run can start between the question and the answer. Then nothing closes, and the warning says why.
    await octave.app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get("octave:command");
      handlers.set("octave:command", (event: unknown, input: { type: string }) => {
        if (input.type !== "discussion.close") return original(event, input);
        handlers.set("octave:command", original);
        return { status: "rejected", reason: "run-active" };
      });
    });
    await askToClose();
    await warning.getByRole("button", { name: "Close 2 sessions" }).click();
    await expect(warning.getByRole("alert")).toContainText("Work is still running.");
    expect(await closedCount()).toBe(before);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(parent).toHaveCount(0);
    expect(await closedCount()).toBe(before + 2);
    const notice = page.locator(".closed-row").filter({ hasText: "Coordinating briefs" });
    await expect(notice.getByRole("button", { name: "Undo" })).toBeFocused();
    await expect(page.getByRole("dialog", { name: "Close discussion" })).toHaveCount(0);
    await sidebar("closed");
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(parent).toHaveAttribute("aria-current", "true");
    await expect(count).toBeVisible();
    await expect(toggle).toBeVisible();
    await expect(notice).toHaveCount(0);
    expect(await closedCount()).toBe(before);
  });

  await test.step("without an open implementation, the discussion still asks", async () => {
    const { discussionId } = await implementationOf(octave);
    await page.evaluate((child) => (globalThis as unknown as Window).octave.closeDiscussion(child), discussionId);
    await expect(toggle).toHaveCount(0);
    await expect(count).toBeVisible();
    const briefs = parent.locator("..").getByRole("button", { name: "Briefs", exact: true });
    const draft = button(page, "Brief: Shared mockups, Not started");
    if (await briefs.getAttribute("aria-expanded") === "false") await briefs.click();
    await expect(count).toBeVisible();
    await sidebar("only-briefs");
    await draft.click();
    await expect(page.getByRole("complementary", { name: "Brief", exact: true }).getByRole("heading", { name: "Shared mockups", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await askToClose();
    await expect(warning).toContainText("1 open brief");
    await expect(warning.getByRole("checkbox")).toHaveCount(0);
    await sidebar("no-sessions");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await warning.getByRole("button", { name: "Close discussion only" }).click();
    await expect(parent).toHaveCount(0);
    await expect(page.locator(".close-warning")).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate((closed) => (globalThis as unknown as Window).octave.reopenDiscussion(closed), id);
    await parent.click();
  });

  await test.step("a start ends the draft while the warning is open, and the last merge ends the count", async () => {
    await askToClose();
    await launch(1);
    await expect(warning.locator(".open-briefs")).toHaveCount(0);
    await expect(warning.getByRole("checkbox", { name: /Shared mockups/ })).not.toBeChecked();
    await button(page, "Cancel").click();
    await expect(count).toHaveCount(0);
    await expect(child("Shared mockups")).toContainText("Working");
    await askToClose();
    const plain = page.getByRole("dialog", { name: "Close discussion" });
    await expect(plain.getByRole("checkbox", { name: /Shared mockups/ })).toBeDisabled();
    await plain.getByText("Cancel").click();
    await expect(plain).toHaveCount(0);
    await merge("Shared mockups", "src/mockups.ts");
    await expect(parent.locator('small[data-status="Merged"]')).toBeVisible();
    await expect(count).toHaveCount(0);
    await sidebar("all-merged");
  });
  await octave.quit();
});

test("briefs that nobody started show before the first merge, and stay when all sessions are closed", async ({ lab, agents }) => {
  test.setTimeout(240_000);
  const root = createShop(lab);
  let octave = await open(lab, agents, root);
  const id = fixtureIds.diagnostics;
  const bridge = <T>(run: (id: string) => T, argument = "") => octave.page.evaluate(run, argument);
  const parent = () => octave.row("Octave", "Agent diagnostics");
  const arrow = (name: "Briefs" | "Implementation sessions") => parent().locator("..").getByRole("button", { name, exact: true });
  const child = (title: string) => octave.page.locator(".sessions .discussion").filter({ hasText: title });
  const drafts = () => octave.page.locator(".draft-brief .title");
  const row = (title: string) => button(octave.page, `Brief: ${title}, Not started`);
  const pane = () => octave.page.getByRole("complementary", { name: "Brief", exact: true });
  const bubble = () => parent().locator(".discussion-marker");
  const status = (name: string) => parent().locator(`small[data-status="${name}"]`);
  const sidebar = async (name: string) => {
    await octave.page.mouse.move(700, 300);
    await octave.page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/before-merge-${name}.png`, animations: "disabled" });
  };
  const closeWork = async () => {
    const { discussionId } = await implementationOf(octave);
    expect(await bridge((id) => (globalThis as unknown as Window).octave.closeDiscussion(id), discussionId)).toMatchObject({ status: "accepted" });
  };
  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.saveSidebarWidth(310));
  await octave.page.reload();
  await parent().click();
  const { approve, launch } = await planBriefs(() => octave, id, root, [["fold", "Fold the list"], ["keys", "Arrow keys"], ["zoom", "Zoom to fit"]]);
  for (const index of [0, 1, 2]) await approve(index);

  await test.step("without any implementation, nothing is added", async () => {
    await expect(bubble()).toBeVisible();
    await expect(arrow("Briefs")).toHaveCount(0);
    await expect(drafts()).toHaveCount(0);
  });

  await test.step("beside running work, each other brief has a row, in the order of the pane", async () => {
    await launch(1);
    await expect(child("Arrow keys")).toContainText("Working");
    await expect(arrow("Implementation sessions")).toHaveAttribute("aria-expanded", "true");
    await expect(drafts()).toHaveText(["Fold the list", "Zoom to fit"]);
    await expect(octave.page.locator(".sessions:not([inert]) li").filter({ has: octave.page.locator(".title") })).toHaveText([/^Arrow keys/, /^Fold the list/, /^Zoom to fit/]);
    await sidebar("running");
    await arrow("Implementation sessions").click();
    await expect(status("Working")).toBeVisible();
    await expect(parent().getByRole("img", { name: /briefs merged/ })).toHaveCount(0);
    await sidebar("running-folded");
    await arrow("Implementation sessions").click();
    await work(agents, (received) => received.includes("Support Arrow keys."), () => {});
    await child("Arrow keys").click();
    await expect(octave.reply.last()).toHaveText("Done.");
  });

  await test.step("dropped work gives its brief back, and closing it leaves only the briefs", async () => {
    const { id: work } = await implementationOf(octave);
    expect(await bridge((id) => (globalThis as unknown as Window).octave.implementations.drop(id, true), work)).toEqual({ status: "accepted" });
    await expect(drafts()).toHaveText(["Fold the list", "Arrow keys", "Zoom to fit"]);
    await parent().click();
    await closeWork();
    await expect(arrow("Implementation sessions")).toHaveCount(0);
    await expect(arrow("Briefs")).toHaveAttribute("aria-expanded", "false");
    await expect(bubble()).toBeHidden();
    await expect(status("Dropped")).toBeVisible();
    await sidebar("closed-folded");
  });

  await octave.quit();
  octave = await open(lab, agents);
  await parent().click();

  await test.step("after a restart, the mouse and the keyboard still reach them", async () => {
    await expect(arrow("Briefs")).toHaveAttribute("aria-expanded", "false");
    await expect(octave.page.locator(".sessions[inert] .draft-brief")).toHaveCount(3);
    await arrow("Briefs").click();
    await row("Arrow keys").click();
    await expect(pane().getByRole("heading", { name: "Arrow keys", exact: true })).toBeVisible();
    // Nothing below says more, so the discussion keeps its own status.
    await expect(status("Dropped")).toBeVisible();
    await expect(status("Dropped")).not.toHaveAttribute("aria-hidden", "true");
    await arrow("Briefs").click();
    await parent().focus();
    await octave.page.keyboard.press("ArrowRight");
    await expect(arrow("Briefs")).toHaveAttribute("aria-expanded", "true");
    await expect(row("Fold the list")).toBeFocused();
    await octave.page.keyboard.press("Enter");
    await expect(pane().getByRole("heading", { name: "Fold the list", exact: true })).toBeVisible();
    await expect(row("Fold the list")).toHaveAttribute("aria-pressed", "true");
    await sidebar("closed-open");
  });

  await test.step("an open brief does not count as selected together with its discussion", async () => {
    await parent().click({ modifiers: ["ControlOrMeta"] });
    await expect(parent()).toHaveAttribute("aria-pressed", "true");
    await expect(row("Fold the list")).toHaveAttribute("aria-pressed", "true");
    await expect(parent().locator("..")).toHaveCSS("border-bottom-left-radius", "8px");
    await sidebar("selected");
    await octave.page.keyboard.press("Escape");
    await expect(parent()).not.toHaveAttribute("aria-pressed", "true");
    await octave.page.keyboard.press("ArrowLeft");
    await expect(parent()).toBeFocused();
    await octave.page.keyboard.press("ArrowLeft");
    await expect(arrow("Briefs")).toHaveAttribute("aria-expanded", "false");
  });

  await test.step("a start takes the row away, also when it fails, and the last one brings the speech bubble back", async () => {
    const titles = ["Fold the list", "Arrow keys", "Zoom to fit"];
    for (const [index, title] of titles.entries()) {
      await launch(index, "exit 1", `again-${index}`);
      await expect(child(title)).toContainText("Setup failed");
      await expect(arrow("Implementation sessions")).toHaveAttribute("aria-expanded", "true");
      await expect(drafts()).toHaveText(titles.slice(index + 1));
      if (index === 0) await sidebar("failed-start");
      await closeWork();
    }
    await expect(arrow("Briefs")).toHaveCount(0);
    await expect(arrow("Implementation sessions")).toHaveCount(0);
    await expect(bubble()).toBeVisible();
    await sidebar("none-left");
  });
  await octave.quit();
});

test("a brief that was never started opens from its row in the sidebar", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const root = createShop(lab);
  const octave = await open(lab, agents, root);
  const { page } = octave;
  const id = fixtureIds.diagnostics;
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1440, 900));
  // The width of the approved mockup.
  await page.evaluate(() => (globalThis as unknown as Window).octave.saveSidebarWidth(264));
  await page.reload();
  const parent = page.locator(".discussion").filter({ hasText: "Agent diagnostics" });
  const other = octave.row("Octave", "Add a currency");
  const elsewhere = page.locator(".discussion-list > li > .session-row > .discussion").filter({ hasNotText: "Agent diagnostics" }).first();
  const pane = page.getByRole("complementary", { name: "Brief", exact: true });
  const editor = pane.getByRole("textbox", { name: "Edit brief" });
  const row = (title: string) => page.getByRole("button", { name: `Brief: ${title}, Not started`, exact: true });
  const tinted = page.locator('.draft-brief[aria-pressed="true"]');
  const data = () => page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
  const save = (brief: object) => page.evaluate(async ([id, empty, next]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    return (await bridge.saveBrief(id, { ...empty, ...(await bridge.getWorkspace()).briefs[id], ...next })).status;
  }, [id, emptyBrief, brief] as const);
  const shot = async (name: string) => {
    await paneSettled(page);
    await page.screenshot({ path: `test-reports/screenshots/draft-row-${name}.png`, animations: "disabled" });
  };

  await parent.click();
  await button(page, "Discussion menu").click();
  await button(page, "Quick fix…").click();
  await page.getByRole("textbox", { name: "Goal" }).fill("Add a currency");
  await startImplementation(page);
  await work(agents, "Add a currency", (checkout) => void commit(checkout, { "src/currency.ts": "export const currency = \"EUR\";\n" }));
  await expect(octave.reply.last()).toHaveText("Done.");
  await openReview(octave);
  await button(page, "Direct local merge").click();
  await button(page, "Merge into main").click();
  await expect(outcome(page)).toContainText("Merged into main");
  await button(page, "Close review").click();
  await expect(page.locator(".right-pane")).toHaveCount(0);
  expect(await save({ goal: "Export the prices." })).toBe("accepted");
  // The window only hears from the core about briefs with a plan. Its own edits it knows already.
  await page.reload();
  const toggle = button(page, "Implementation sessions");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  await test.step("the only brief of a discussion opens, and keeps what the person was writing", async () => {
    const single = row("Agent diagnostics");
    await expect(single).toHaveAttribute("aria-pressed", "false");
    await elsewhere.click();
    await single.click();
    await expect(parent).toHaveAttribute("aria-current", "true");
    await expect(pane).toContainText("Export the prices.");
    await expect(single).toHaveAttribute("aria-pressed", "true");
    await shot("single");
    await button(pane, "Edit").click();
    await editor.fill("Export the prices as a table.");
    await elsewhere.click();
    await expect(tinted).toHaveCount(0);
    await single.click();
    await expect(editor).toHaveValue("Export the prices as a table.");
    await button(pane, "Cancel").click();
    await button(pane, "Close brief").click();
    await expect(tinted).toHaveCount(0);
  });

  const long = "Keyboard moves between all screens of a long flow";
  const outcomes = [["fold", "Collapse flows"], ["keys", long], ["zoom", "Zoom to fit"]].map(([key, title]) => ({ id: key!, title: title!, document: `Support ${title}.`, requires: [], mockups: [] }));
  expect(await save({ plan: { branch: "main", outcomes } })).toBe("accepted");
  await expect(page.locator(".draft-brief")).toHaveCount(3);
  await expect(openPane(page)).toHaveCount(0);

  await test.step("each row has the sign of a brief in line with the sessions, and only its title is shortened", async () => {
    const [sign, diamond] = [(await row(long).locator("svg").boundingBox())!, (await other.locator('svg[data-icon="implementation"]').boundingBox())!];
    expectNear(sign.x, diamond.x);
    expectNear(sign.width, diamond.width);
    const cut = (part: Locator) => part.evaluate((element) => element.scrollWidth > element.clientWidth);
    for (const width of [264, 200]) {
      await page.evaluate((next) => { ((globalThis as any).document.querySelector(".sidebar")).style.width = `${next}px`; }, width);
      expect(await cut(row(long).locator(".title"))).toBe(true);
      expect(await cut(row(long).locator("small"))).toBe(false);
      await expect(row(long).locator("small")).toBeInViewport({ ratio: 1 });
      expect((await row(long).boundingBox())!.height).toBe(35);
    }
    await page.locator(".sidebar").screenshot({ path: "test-reports/screenshots/draft-row-narrow.png", animations: "disabled" });
    await page.evaluate(() => { ((globalThis as any).document.querySelector(".sidebar")).style.width = "264px"; });
    await page.mouse.move(700, 300);
    await page.screenshot({ path: "test-reports/screenshots/draft-row-closed.png", animations: "disabled" });
  });

  const before = await data();
  await test.step("a row opens exactly its brief, from another discussion and from a page as well", async () => {
    await elsewhere.click();
    await row(long).click();
    await expect(pane.getByRole("heading", { name: long, exact: true })).toBeVisible();
    await expect(tinted).toHaveCount(1);
    await expect(row(long)).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(700, 300);
    await shot("open");
    await row("Zoom to fit").click();
    await expect(pane.getByRole("heading", { name: "Zoom to fit", exact: true })).toBeVisible();
    // A second click keeps it open.
    await row("Zoom to fit").click();
    await expect(openPane(page)).toHaveCount(1);
    await page.locator(".project-link", { hasText: "Octave" }).click();
    await expect(tinted).toHaveCount(0);
    await row("Collapse flows").click();
    await expect(pane.getByRole("heading", { name: "Collapse flows", exact: true })).toBeVisible();
    await expect(row("Collapse flows")).toHaveAttribute("aria-pressed", "true");
  });

  await test.step("the tint follows the pane, and goes when it closes or shows something else", async () => {
    await pane.getByRole("complementary", { name: "Dependency lanes" }).getByRole("button", { name: /Zoom to fit/ }).click();
    await expect(tinted).toHaveCount(1);
    await expect(row("Zoom to fit")).toHaveAttribute("aria-pressed", "true");
    await button(pane, "Plan destination").click();
    await expect(tinted).toHaveCount(0);
    await row("Zoom to fit").click();
    await expect(tinted).toHaveCount(1);
    // Another brief takes the place of one that is gone, in the pane and in the sidebar.
    expect(await save({ plan: { branch: "main", outcomes: outcomes.slice(0, 2) } })).toBe("accepted");
    await expect(pane.getByRole("heading", { name: "Collapse flows", exact: true })).toBeVisible();
    await expect(row("Collapse flows")).toHaveAttribute("aria-pressed", "true");
    expect(await save({ plan: { branch: "main", outcomes } })).toBe("accepted");
    await expect(row("Zoom to fit")).toHaveAttribute("aria-pressed", "false");
    await button(page, "Memory").click();
    await expect(tinted).toHaveCount(0);
    await row("Zoom to fit").click();
    await expect(tinted).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(tinted).toHaveCount(0);
    await expect(openPane(page)).toHaveCount(0);
    await expect(row("Zoom to fit")).toBeFocused();
  });

  await test.step("the keyboard reaches and opens a row", async () => {
    await other.focus();
    await page.keyboard.press("ArrowDown");
    await expect(row("Collapse flows")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(row(long)).toBeFocused();
    expect(await row(long).evaluate((element) => (globalThis as any).getComputedStyle(element).outline)).toContain("solid 2px");
    await page.screenshot({ path: "test-reports/screenshots/draft-row-focus.png", animations: "disabled" });
    await page.keyboard.press("Enter");
    await expect(pane.getByRole("heading", { name: long, exact: true })).toBeVisible();
    await expect(row(long)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(parent).toBeFocused();
  });

  await test.step("unsaved text stays with its brief, and so does the reason that it was not saved", async () => {
    await button(pane, "Edit").click();
    await editor.fill("Support arrow keys.");
    await octave.app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get("octave:command");
      handlers.set("octave:command", (event: unknown, input: { type: string }) => {
        if (input.type !== "brief.save") return original(event, input);
        handlers.set("octave:command", original);
        return { status: "rejected", reason: "conflict" };
      });
    });
    await button(pane, "Save").click();
    await expect(pane.getByRole("alert")).toContainText("Could not save.");
    await row("Collapse flows").click();
    await expect(pane.getByRole("heading", { name: "Collapse flows", exact: true })).toBeVisible();
    await expect(editor).toHaveCount(0);
    await expect(pane.getByRole("alert")).toHaveCount(0);
    await elsewhere.click();
    await row(long).click();
    await expect(editor).toHaveValue("Support arrow keys.");
    await button(pane, "Cancel").click();
  });

  // Nothing here approved a brief or started work.
  const after = await data();
  expect(after.briefWork.revisions).toEqual(before.briefWork.revisions);
  expect(after.implementations.length).toBe(before.implementations.length);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await octave.quit();
});

test("a conflict goes back to the agent, and a cleanup that cannot finish waits without touching the merge", async ({ lab, agents }) => {
  test.setTimeout(300_000);
  const root = createShop(lab);
  let octave = await open(lab, agents, root);
  await openQuickFix(octave, "Raise the price");
  await expect(field(octave.page, "Merge into")).toHaveText("main");
  await startImplementation(octave.page);
  const { folder } = await work(agents, "Raise the price", (checkout) => {
    commit(checkout, { "src/price.ts": "export const price = 2;\n" });
    write(checkout, { ".env": "secret\n", "node_modules/a.js": "", "test-reports/a.txt": "" });
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  const target = commit(root, { "src/price.ts": "export const price = 9;\n" });
  let review = await openReview(octave);

  await test.step("asking for resolution sends immediately and preserves the draft", async () => {
    await expect(completion(review)).toContainText("1 file conflicts with main");
    await expect(completion(review)).toContainText("Nothing was merged.");
    await expect(button(review, "Merge into main")).toBeDisabled();
    await shot(review, "10-conflict");
    await octave.message.fill("For later");
    await button(review, "Ask agent to resolve conflicts").click();
    await work(agents, "Do not push or switch branches.", (checkout) => {
      expect(() => git(checkout, "merge", target)).toThrow();
      commit(checkout, { "src/price.ts": "export const price = 10;\n" }, "Merge main");
    });
    await expect(octave.message).toHaveValue("For later");
    expect(head(root, "main")).toBe(target);
  });

  await test.step("the first merge in a repository asks how it is merged", async () => {
    await expect(completion(review)).toContainText("Nobody has decided yet how work in this repository gets into main.");
    await shot(review, "12-first-choice");
    await button(review, "Manual").click();
    await expect(completion(review)).toContainText("This repository is merged by hand");
    await expect(button(review, "Merge into main")).toHaveCount(0);
    await octave.page.evaluate(async () => {
      const { octave: bridge } = globalThis as unknown as Window;
      const { id, delivery } = (await bridge.getWorkspace()).repositories[0]!;
      await bridge.completion.saveDelivery(id, { ...delivery!, mode: null });
    });
    await button(review, "Direct local merge").click();
    await expect(button(review, "Merge into main")).toBeEnabled();
  });

  // As a terminal would, that nobody has closed.
  const terminal = spawn("/bin/sleep", ["120"], { cwd: folder, stdio: "ignore" });
  try {
    await test.step("one checkbox decides about the worktree, whatever Git ignores in it", async () => {
      const removal = review.getByRole("checkbox", { name: "Remove the worktree after a merge" });
      await expect(removal).toBeChecked();
      await expect(completion(review).getByRole("checkbox")).toHaveCount(1);
      await expect(completion(review)).not.toContainText(/\.env|node_modules|test-reports/);
      await shot(review, "13-ignored-files");
    });

    await test.step("the merge counts, although the cleanup cannot finish", async () => {
      await button(review, "Merge into main").click();
      await expect(completion(review)).toContainText("Cleanup pending");
      expect(head(root, "main")).toBe(head(folder));
      await shot(review, "14-cleanup-pending");
      await button(review, "Close review").click();
      await expect(octave.row("Octave", "Raise the price")).toContainText("Cleanup pending");
      await expect(button(octave.page, "Retry cleanup")).toBeEnabled();
      await octave.screenshot("15-cleanup-pending-discussion");
      await resize(octave, 760, 480);
      await expect(button(octave.page, "Retry cleanup")).toBeInViewport({ ratio: 1 });
      await expect(octave.message).toBeInViewport();
      await octave.screenshot("16-smallest-discussion");
      await button(octave.page, "Retry cleanup").click();
      await expect.poll(() => octave.diagnostics().filter(({ name }) => name === "completion.cleaned").length).toBe(2);
      await expect(completion(octave.page)).toContainText("A program works in this checkout");
    });
  } finally {
    await octave.crash();
    terminal.kill();
  }

  const merged = head(root, "main");
  octave = await open(lab, agents);
  await test.step("after a crash it is still in reach, and trying again never merges again", async () => {
    await octave.row("Octave", "Raise the price").click();
    await expect(completion(octave.page)).toContainText("Cleanup pending");
    expect(readFileSync(join(folder, ".env"), "utf8")).toBe("secret\n");
    await button(octave.page, "Keep worktree").click();
    await expect(completion(octave.page)).toContainText("The worktree is kept.");
    await button(octave.page, "Remove worktree").click();
    await expect(completion(octave.page)).toContainText("The worktree was removed.");
    expect(existsSync(folder)).toBe(false);
    expect(head(root, "main")).toBe(merged);
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(git(root, "stash", "list")).toBe("");
    review = await openReview(octave);
    await tree(review).getByRole("button", { name: /^price/ }).click();
    await expect(review.getByText("export const price = 10;")).toBeVisible();
  });
  await octave.quit();
});

test("a merged branch goes after its time, which each project can choose, and comes back when asked for", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const root = createShop(lab);
  let octave = await open(lab, agents, root);
  await openQuickFix(octave, "Raise the price");
  await startImplementation(octave.page);
  const { folder } = await work(agents, "Raise the price", (checkout) => void commit(checkout, { "src/price.ts": "export const price = 2;\n" }));
  await expect(octave.reply.last()).toHaveText("Done.");
  const branch = (await implementationOf(octave)).branch!;
  const source = head(folder);
  const hasBranch = () => git(root, "for-each-ref", `refs/heads/${branch}`) !== "";
  await openReview(octave);
  await button(octave.page, "Direct local merge").click();
  await expect(button(octave.page, "Merge into main")).toBeEnabled();
  await test.step("the merge asks nothing about the branch and promises nothing", async () => {
    await expect(completion(octave.page).getByRole("checkbox")).toHaveCount(1);
    await expect(completion(octave.page).getByTitle("The discussion is kept.")).toBeVisible();
    await shot(octave.page, "20-merge-view");
    await button(octave.page, "Merge into main").click();
    await expect(outcome(octave.page)).toContainText("The worktree was removed. This discussion is kept.");
    expect(hasBranch()).toBe(true);
  });
  await octave.quit();

  // As if all of this had been eight days ago, also for the history of the branch.
  const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"));
  database.prepare("UPDATE implementation_completions SET merged_at = ?").run(new Date(Date.now() - 8 * 86_400_000).toISOString());
  database.close();
  git(root, "reflog", "expire", "--expire=all", `refs/heads/${branch}`);

  octave = await open(lab, agents);
  const { page } = octave;
  const settings = page.getByRole("dialog", { name: "Settings" });
  const ready = settings.getByText("Merged branches ready to delete").locator("xpath=following-sibling::dd");
  const openStorage = async () => {
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Storage" }).click();
  };
  await test.step("Storage counts it, and follows the chosen time at once", async () => {
    await openStorage();
    await expect(ready).toHaveText("1");
    await shot(page, "21-storage");
    await choose(settings, "Delete merged branches", "After 30 days");
    await expect(settings.getByRole("status")).toHaveText("Saved");
    await expect(ready).toHaveText("0");
    await expect(button(page, "Clean up now")).toBeDisabled();
    await expect(field(settings, "Compress closed discussions")).toHaveText("After 24 hours");
    await shot(page, "22-storage-nothing-ready");
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  });

  await test.step("the project follows that choice until it has its own", async () => {
    await button(page, "Octave menu").click();
    await button(page, "Project settings").click();
    const form = page.getByRole("form", { name: "Project settings" });
    await expect(field(form, "Delete merged branches")).toHaveText("Global default · After 30 days");
    await field(form, "Delete merged branches").scrollIntoViewIfNeeded();
    await expect(button(form, "Save changes")).toHaveCount(0);
    await shot(page, "23-project-follows");
    await choose(form, "Delete merged branches", "After 24 hours");
    await expect(form).toContainText("Set for this project");
    await choose(form, "Delete merged branches", "Global default · After 30 days");
    await expect(button(form, "Save changes")).toHaveCount(0);
    await choose(form, "Delete merged branches", "After 24 hours");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await shot(page, "24-project-override");
  });

  await test.step("“Clean up now” deletes the branch", async () => {
    await openStorage();
    await expect(ready).toHaveText("1");
    await button(page, "Clean up now").click();
    await expect(settings.getByRole("status")).toHaveText("Cleanup complete. 1 branch deleted.");
    await expect(ready).toHaveText("0");
    expect(hasBranch()).toBe(false);
    await shot(page, "25-storage-cleaned");
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  });

  await test.step("the discussion and its changes still open, and the worktree can come back", async () => {
    await octave.row("Octave", "Raise the price").click();
    await expect(octave.reply.last()).toHaveText("Done.");
    await openReview(octave);
    await tree(page).getByRole("button", { name: /^price/ }).click();
    await expect(page.getByText("export const price = 2;")).toBeVisible();
    await button(page, "Close review").click();
    await expect(page.locator(".right-pane")).toHaveCount(0);
    await shot(page, "26-branch-gone");
    await button(completion(page), "Make it again").click();
    await expect(completion(page)).toContainText("The worktree is kept.");
    expect(head(root, branch)).toBe(source);
    expect(head(folder)).toBe(source);
    await shot(page, "27-made-again");
  });
  await octave.quit();
});

test("a dropped implementation goes for good after its discussion was closed, as long as Storage includes it", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const root = createShop(lab);
  let octave = await open(lab, agents, root);
  await openQuickFix(octave, "Raise the price");
  await startImplementation(octave.page);
  const { folder } = await work(agents, "Raise the price", (checkout) => {
    commit(checkout, { "src/price.ts": "export const price = 2;\n" });
    write(checkout, { "src/name.ts": "export const name = \"Not committed\";\n" });
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  const branch = (await implementationOf(octave)).branch!;
  const isThere = () => [existsSync(folder), git(root, "for-each-ref", `refs/heads/${branch}`) !== ""];
  for (const name of ["Drop this work", "Close discussion"]) {
    await button(octave.page, "Discussion menu").click();
    await button(octave.page, name).click();
  }
  await expect.poll(() => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace().then(({ implementations, discussions }) => {
    const { isDropped, discussionId } = implementations.at(-1)!;
    return isDropped && discussions.find(({ id }) => id === discussionId)!.closedAt !== null;
  }))).toBe(true);
  await octave.quit();

  const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"));
  database.prepare("UPDATE discussions SET closed_at = ? WHERE closed_at IS NOT NULL").run(new Date(Date.now() - 8 * 86_400_000).toISOString());
  database.close();

  octave = await open(lab, agents);
  let settings = octave.page.getByRole("dialog", { name: "Settings" });
  const parts = () => ({
    toggle: settings.getByRole("switch", { name: "Include dropped implementations" }),
    ready: settings.getByText("Dropped implementations ready to delete").locator("xpath=following-sibling::dd"),
    box: settings.getByRole("region", { name: "Automatic cleanup" }),
    status: settings.getByRole("status"),
  });
  const openStorage = async () => {
    await octave.page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Storage" }).click();
  };
  await test.step("it is on at first, and says what it deletes and when", async () => {
    await openStorage();
    const { toggle, ready, box } = parts();
    await expect(toggle).toBeChecked();
    await expect(toggle).toHaveAccessibleDescription("Permanently delete the worktree and local branch 7 days after the discussion closes, including unmerged commits and uncommitted files.");
    await expect(ready).toHaveText("1");
    await shot(octave.page, "30-dropped-on");
    await choose(settings, "Delete merged branches", "After 30 days");
    await expect(box).toContainText("local branch 30 days after the discussion closes");
    await expect(ready).toHaveText("0");
    await choose(settings, "Delete merged branches", "After 7 days");
    await expect(ready).toHaveText("1");
  });

  await test.step("off keeps everything, by a click on the words or a key", async () => {
    const { toggle, ready, box, status } = parts();
    await box.getByText("Include dropped implementations").click();
    await expect(toggle).not.toBeChecked();
    await expect(status).toHaveText("Saved");
    await expect(ready).toHaveText("0");
    await expect(button(settings, "Clean up now")).toBeDisabled();
    await toggle.focus();
    await octave.page.keyboard.press("Space");
    await expect(toggle).toBeChecked();
    await octave.page.keyboard.press("Space");
    await expect(toggle).not.toBeChecked();
    await shot(octave.page, "31-dropped-off");
  });

  await test.step("Never turns it off without changing the choice, also through a restart", async () => {
    const { toggle, box } = parts();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await choose(settings, "Delete merged branches", "Never");
    await expect(toggle).toBeDisabled();
    await expect(toggle).toBeChecked();
    await expect(box).toContainText("Branch cleanup is set to Never. Dropped worktrees and branches are kept.");
    await shot(octave.page, "32-dropped-never");
    await choose(settings, "Delete merged branches", "After 7 days");
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await octave.quit();
    octave = await open(lab, agents);
    settings = octave.page.getByRole("dialog", { name: "Settings" });
    await openStorage();
    await expect(parts().toggle).toBeEnabled();
    await expect(parts().toggle).not.toBeChecked();
    expect(isThere()).toEqual([true, true]);
  });

  await test.step("the cleanup deletes the worktree and the branch", async () => {
    const { toggle, ready, status } = parts();
    await toggle.click();
    await expect(ready).toHaveText("1");
    await button(settings, "Clean up now").click();
    await expect(status).toHaveText("Cleanup complete. 1 dropped implementation deleted.");
    await expect(ready).toHaveText("0");
    expect(isThere()).toEqual([false, false]);
    expect(worktrees(root)).toBe(1);
    await shot(octave.page, "33-dropped-cleaned");
    await octave.page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  });

  await test.step("the discussion still opens and says what happened", async () => {
    await octave.page.evaluate(async () => {
      const { octave: bridge } = globalThis as unknown as Window;
      await bridge.reopenDiscussion((await bridge.getWorkspace()).implementations.at(-1)!.discussionId);
    });
    await octave.row("Octave", "Raise the price").click();
    const issue = octave.page.getByRole("region", { name: "Implementation needs you" });
    await expect(issue).toContainText("The worktree and branch were deleted");
    await expect(issue.getByRole("button")).toHaveCount(0);
    await shot(octave.page, "34-dropped-reopened");
  });
  await octave.quit();
});

async function resize(octave: Instance, width: number, height: number) {
  await octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(...size), [width, height] as [number, number]);
}

test("ask about an unfinished Git operation without enabling merge", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const capture = async (page: Page, state: string) => {
    const folder = process.env["OCTAVE_SCREENSHOTS"];
    if (folder) await completion(page).screenshot({ path: join(folder, `checkout-${state}.png`), animations: "disabled", scale: "css" });
  };
  const root = createShop(lab);
  const octave = await open(lab, agents, root);
  await openQuickFix(octave, "Raise the price");
  await startImplementation(octave.page);
  const { folder } = await work(agents, "Raise the price", (checkout) => {
    commit(checkout, { "src/price.ts": "export const price = 2;\n" });
    commit(root, { "src/price.ts": "export const price = 3;\n" });
    expect(() => git(checkout, "merge", "main")).toThrow();
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  const page = await openReview(octave);
  const ask = button(page, "Ask agent to check");
  const merge = button(page, "Merge into main");
  await expect(ask).toBeEnabled();
  await expect(merge).toBeDisabled();
  await capture(page, "busy");
  await ask.hover();
  await capture(page, "hover");
  await ask.click();
  await capture(page, "sending");
  const { text } = await work(agents, (received) => received.includes("Check which Git operation"), () => {});
  expect(text).toContain(root);
  expect(text).toContain(folder);
  await expect(button(page, "Prompt sent")).toBeDisabled();
  await expect(merge).toBeDisabled();
  await capture(page, "sent");
  git(folder, "merge", "--abort");
  await expect(completion(page)).not.toContainText("Prompt sent");
  await expect(ask).toHaveCount(0);
});

test("a sidebar conflict can be sent to the original agent while drafting elsewhere", async ({ lab, agents }) => {
  const root = createShop(lab);
  const octave = await open(lab, agents, root);
  await openQuickFix(octave, "Raise the price");
  await startImplementation(octave.page);
  const { folder } = await work(agents, "Raise the price", checkout => write(checkout, { "src/price.ts": "export const price = 2;\n" }));
  await expect(octave.reply.last()).toHaveText("Done.");
  const target = commit(root, { "src/price.ts": "export const price = 9;\n" });
  const page = await openReview(octave);
  await button(page, "Direct local merge").click();
  await button(page, "Merge into main").click();
  await button(page, "Commit and merge").click();
  const other = octave.row("Octave", "Agent diagnostics");
  await other.click();
  await octave.message.fill("Keep this draft");
  const badge = button(page, "Conflict");
  await expect(badge).toBeVisible();
  await shot(page, "sidebar-alert");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await badge.hover();
  const panel = page.getByRole("dialog", { name: "Merge blocked by conflicts" });
  await expect(panel).toBeVisible();
  await panel.hover();
  await expect(panel).toContainText("main");
  await shot(page, "sidebar-conflict");
  await page.mouse.move(2, 2);
  await expect(panel).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await badge.focus();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(button(page, "Dismiss")).toBeFocused();
  commit(folder, { "src/price.ts": "export const price = 3;\n" });
  await expect(panel).toContainText("The branches have changed.");
  await shot(page, "sidebar-changed");
  await button(page, "Ask agent to resolve").click();
  await expect(panel).toBeHidden();
  await expect(page.getByText("Agent asked to resolve conflicts")).toHaveCount(0);
  await shot(page, "sidebar-asked");
  await work(agents, "Do not push or switch branches.", checkout => {
    expect(checkout).toBe(folder);
    expect(() => git(checkout, "merge", target)).toThrow();
    commit(checkout, { "src/price.ts": "export const price = 10;\n" });
  });
  await expect(other).toHaveAttribute("aria-current", "true");
  await expect(octave.message).toHaveValue("Keep this draft");
  await expect(badge).toHaveCount(0);
  await octave.quit();
});

test("62 uncommitted files fit in one row and disclose their details", async ({ lab, agents }) => {
  const octave = await open(lab, agents, createShop(lab));
  await openQuickFix(octave, "Add examples");
  await startImplementation(octave.page);
  const files = Object.fromEntries(Array.from({ length: 62 }, (_, index) => [`examples/sample-${String(index).padStart(2, "0")}.ts`, "export {};\n"]));
  await work(agents, "Add examples", (folder) => write(folder, files));
  await expect(octave.reply.last()).toHaveText("Done.");
  const page = await openReview(octave);
  await button(page, "Direct local merge").click();
  const toggle = button(page, "62 files with uncommitted changes");
  const ask = button(page, "Ask agent to commit");
  const notice = completion(page).locator(".uncommitted");
  const details = notice.locator(".notice-files");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(details).toBeHidden();
  const resize = (width: number) => page.locator(".review-pane").evaluate((pane, size) => {
    Object.assign(pane.style, { position: "fixed", inset: "0 0 0 auto", width: size + "px", maxWidth: "none" });
  }, width);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await resize(948);
  // On one row.
  await expect.poll(async () => (await notice.boundingBox())!.height).toBeLessThan(60);
  await expect(ask).toBeInViewport();
  await toggle.click();
  await expect(details).toContainText("examples/sample-00.ts");
  await expect(details).toContainText("and 57 more");
  await expect(details.getByText("Commit by hand in", { exact: false })).toBeVisible();
  await resize(340);
  await expect(ask).toBeInViewport();
  expect(await notice.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
  await toggle.press("Enter");
  await expect(details).toBeHidden();
  await expect(ask).toBeEnabled();
});

/** Seven files changed on both sides, six of them with the same name. The review is open. */
async function openConflict(lab: Lab, agents: StandInAgents) {
  const root = createShop(lab);
  const folders = ["account", "basket", "catalog", "checkout", "delivery", "search/filters/with/a/long/path/for/one/list"];
  const pages = (text: string) => Object.fromEntries([...folders.map((folder) => `src/${folder}/index.ts`), "src/price.ts"].map((path) => [path, `export const label = "${text}";\n`]));
  commit(root, pages("start"));
  const octave = await open(lab, agents, root, "squash");
  const { page } = octave;
  await openQuickFix(octave, "Rename the labels");
  await startImplementation(page);
  const { folder } = await work(agents, "Rename the labels", (checkout) => void commit(checkout, pages("ours")));
  await expect(octave.reply.last()).toHaveText("Done.");
  const long = "release/a-destination-with-a-name-that-is-much-longer-than-the-pane-has-room-for";
  git(root, "switch", "--quiet", "--create", long);
  commit(root, pages("theirs"));
  git(root, "switch", "--quiet", "main");
  commit(root, pages("theirs"));
  await openReview(octave);

  const pane = page.locator(".review-pane");
  const notice = completion(page).locator(".file-notice");
  const row = notice.locator(".notice-row");
  const list = notice.locator(".notice-files");
  const toggle = page.getByRole("button", { name: /^7 files conflict with / });
  const ask = button(page, "Ask agent to resolve conflicts");
  const merge = button(page, "Squash and merge into main");
  const resize = async (width: number) => {
    await pane.evaluate((element, size) => Object.assign(element.style, { position: "fixed", inset: "0 0 0 auto", width: size + "px", maxWidth: "none" }), width);
    await expect.poll(async () => Math.abs((await pane.boundingBox())!.width - width)).toBeLessThan(1);
  };
  const capture = async (name: string) => {
    await page.mouse.move(2, 2);
    await pane.screenshot({ path: `test-reports/screenshots/conflict-${name}.png`, animations: "disabled" });
  };
  /** One row that does not move, with everything inside of the pane. */
  const expectFits = async (width: number) => {
    await resize(width);
    // Two rows would be much higher.
    expect((await row.boundingBox())!.height).toBeLessThan(60);
    await expect(ask).toBeInViewport({ ratio: 1 });
    await expect(completion(page).locator(".merge-row .primary")).toBeInViewport({ ratio: 1 });
    expect(await completion(page).evaluate((bar) => [bar, ...bar.querySelectorAll(".notice-row, .merge-row, .ask-agent, .notice-paths")].filter((part) => part.scrollWidth > part.clientWidth).map((part) => part.className))).toEqual([]);
    const [count, action] = [(await toggle.boundingBox())!, (await ask.boundingBox())!];
    expect(count.x + count.width).toBeLessThanOrEqual(action.x);
    expect(count.width).toBeGreaterThan(40);
  };
  await expect(toggle).toBeVisible();
  return { root, folder, long, pages, octave, page, pane, notice, row, list, toggle, ask, merge, resize, capture, expectFits };
}

test("conflicts stay on one row beside the agent button, and their paths open below it", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const { long, octave, page, pane, notice, row, list, toggle, ask, resize, capture, expectFits } = await openConflict(lab, agents);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await test.step("the row keeps its height at every width, also with a long destination", async () => {
    for (const width of [770, 490, 430, 360, 280]) {
      await expectFits(width);
      await expect(completion(page).locator(".merge-row .primary")).toHaveText(/^Squash/);
      await capture(String(width));
    }
    await resize(490);
    await toggle.click();
    await expect(list).toBeVisible();
    await expect(list.locator("code")).toHaveCount(7);
    await expect(list).toContainText("Nothing was merged into main.");
    await expect(list).toContainText("src/account/index.ts");
    await expect(list).toContainText("src/basket/index.ts");
    await expectFits(280);
    await capture("open-280");
    await resize(490);
    await capture("open-490");
    await resize(770);
    await capture("open-770");
    await toggle.click();
    await expect(list).toBeHidden();
    await choose(page, "Destination", long);
    await expect(page.getByRole("button", { name: `7 files conflict with ${long}. Nothing was merged.` })).toBeVisible();
    for (const width of [770, 490, 360, 280]) await expectFits(width);
    await resize(770);
    await capture("long-branch-770");
    await choose(page, "Destination", "main");
    await expect(page.getByRole("button", { name: "7 files conflict with main. Nothing was merged." })).toBeVisible();
  });

  await test.step("the whole row is the target, and the paths are not", async () => {
    await resize(770);
    await ask.hover();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const box = (await row.boundingBox())!;
    expectNear(box.width, (await notice.boundingBox())!.width);
    // Between the words and the button, and at the very edge.
    await page.mouse.move(box.x + 2, box.y + 2);
    await page.mouse.down();
    await pane.screenshot({ path: "test-reports/screenshots/conflict-pressed.png" });
    await page.mouse.up();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await list.locator("code").first().click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.press("Enter");
    await expect(list).toBeHidden();
    await page.mouse.move(2, 2);
    await pane.screenshot({ path: "test-reports/screenshots/conflict-focus.png", animations: "disabled" });
  });

  await test.step("the row stands still while the list opens and closes, also after a change of mind on the way", async () => {
    const place = await row.boundingBox();
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      for (let click = 0; click < 3; click += 1) await toggle.click();
      await expect(list).toBeVisible();
      expectNear(await row.boundingBox(), place);
      await toggle.click();
      await expect(list).toBeHidden();
      expectNear(await row.boundingBox(), place);
    }
  });

  await octave.quit();
});

/** Holds commands to the core, or answers them itself, until the test lets them go on. */
async function holdCommands({ app }: Instance) {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...input: unknown[]) => Promise<unknown>> })._invokeHandlers;
    const original = handlers.get("octave:command")!;
    const held = new Map<string, { gate: Promise<void>; release: () => void; answer: unknown }>();
    const seen: string[] = [];
    Object.assign(globalThis, { commands: { held, seen } });
    handlers.set("octave:command", async (...input) => {
      const { type } = input[1] as { type: string };
      seen.push(type);
      const hold = held.get(type);
      await hold?.gate;
      return hold?.answer ?? original(...input);
    });
  });
  type Commands = { commands: { held: Map<string, { gate: Promise<void>; release: () => void; answer: unknown }>; seen: string[] } };
  return {
    hold: (type: string, answer?: object) => app.evaluate((_, [type, answer]) => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      (globalThis as unknown as Commands).commands.held.set(type, { gate, release, answer });
    }, [type, answer] as const),
    release: (type: string) => app.evaluate((_, type) => {
      const { held } = (globalThis as unknown as Commands).commands;
      held.get(type)!.release();
      held.delete(type);
    }, type),
    count: (type: string) => app.evaluate((_, type) => (globalThis as unknown as Commands).commands.seen.filter((other) => other === type).length, type),
  };
}

test("asking the agent answers at once, and the button never comes back before the review knows better", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const { octave, page, row, ask, resize, capture } = await openConflict(lab, agents);
  const request = "completion.ask-resolution";
  const { hold, release, count } = await holdCommands(octave);
  const button = completion(page).locator(".ask-agent");
  const askKeys = "ControlOrMeta+Shift+C";
  await expect(ask).toBeEnabled();
  const height = (await row.boundingBox())!.height;
  // Every state of the button, also the ones that nobody would see in time.
  await page.evaluate(`{
    const bar = document.querySelector(".ask-agent").closest("section, .completion");
    window.askStates = [];
    const note = () => {
      const button = bar.querySelector(".ask-agent");
      const state = !button ? "gone" : button.ariaLabel + (button.disabled ? " off" : " on");
      if (askStates.at(-1) !== state) askStates.push(state);
    };
    note();
    new MutationObserver(note).observe(bar, { subtree: true, childList: true, attributes: true });
  }`);
  const states = () => page.evaluate<string[]>(`askStates.splice(0)`);
  const expectFits = async (name: string) => {
    for (const width of [760, 600, 490, 430, 360, 330, 280]) {
      await resize(width);
      expect((await row.boundingBox())!.height, String(width)).toBeCloseTo(height, 0);
      await expect(button).toBeInViewport({ ratio: 1 });
      // The light lies on the border, which is outside of what a button counts as its own.
      expect(await completion(page).evaluate((bar) => [bar, ...bar.querySelectorAll(".notice-row, .ask-agent")].filter((part) => part.scrollWidth > part.clientWidth + (part.matches("[data-lit]") ? 1 : 0)).map((part) => part.className)), String(width)).toEqual([]);
      if ([760, 490, 330].includes(width)) await capture(`${name}-${width}`);
    }
    await resize(490);
  };

  await test.step("the click shows the light and the words at once, and nothing sends it twice", async () => {
    await hold(request);
    const place = await button.boundingBox();
    await button.click();
    await expect(button).toHaveAttribute("data-lit", "true", { timeout: 150 });
    await expect(button).toHaveAccessibleName("Sending");
    await expect(button).toHaveAttribute("aria-busy", "true");
    expectNear(await button.boundingBox(), place);
    await page.keyboard.press(askKeys);
    await button.dispatchEvent("click");
    await expectFits("asking");
    await expect(completion(page).page().getByText("The branches have changed.")).toHaveCount(0);
    expect(await count(request)).toBe(1);
  });

  await test.step("it stays through every look that began too early, and then makes room for the agent", async () => {
    await hold("completion.look");
    await release(request);
    await expect(button).toHaveAccessibleName("Prompt sent");
    await expect(button).toBeDisabled();
    await expectFits("asked");
    await page.keyboard.press(askKeys);
    const claude = await agents.claude("Do not push or switch branches.");
    const message = await claude.message(1);
    claude.takes(message);
    claude.init();
    await release("completion.look");
    await expect(completion(page)).toContainText("Agent working");
    expect(await count(request)).toBe(1);
    expect(await states()).toEqual(["Ask agent to resolve conflicts on", "Sending off", "Prompt sent off", "gone"]);
    // It gives up without a merge, so the conflicts are still there.
    claude.says("I could not decide.");
    claude.result([message], 200);
    claude.idle();
    await expect(ask).toBeEnabled();
    await expect(button).not.toHaveAttribute("data-lit", "true");
  });

  await test.step("a request that was refused leaves the button as it was", async () => {
    await hold(request, { status: "rejected", reason: "stale" });
    await states();
    await completion(page).locator(".merge-row").click({ position: { x: 4, y: 4 } });
    await page.keyboard.press(askKeys);
    await expect(button).toHaveAccessibleName("Sending");
    await release(request);
    await expect(ask).toBeEnabled();
    await expect(page.getByText("The branches have changed.", { exact: false })).toBeVisible();
    // It can still be off for the one drawing in which the answer arrives.
    expect((await states()).filter((state) => state !== "Ask agent to resolve conflicts off")).toEqual(["Sending off", "Ask agent to resolve conflicts on"]);
  });

  await octave.quit();
});

test("the keys of the review press its buttons, once and only there", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const { root, folder, pages, octave, page, pane, notice, row, toggle, ask, merge, resize, capture, expectFits } = await openConflict(lab, agents);
  const presses = await trackReviewKeys(page);
  const askKeys = "ControlOrMeta+Shift+C";
  const mergeKeys = "ControlOrMeta+Shift+M";
  const dialog = squashDialog(page);

  await test.step("the keys work from anywhere in the review, only there, and not for what is turned off", async () => {
    await expect(ask).toHaveAttribute("aria-keyshortcuts", process.platform === "darwin" ? "Meta+Shift+C" : "Control+Shift+C");
    await expect(ask.locator("kbd")).toHaveText(process.platform === "darwin" ? "⇧⌘C" : "Ctrl+Shift+C");
    await expect(merge.locator("kbd")).toHaveText(process.platform === "darwin" ? "⇧⌘M" : "Ctrl+Shift+M");
    await octave.message.focus();
    await page.keyboard.press(askKeys);
    await page.keyboard.press(mergeKeys);
    expect(await presses()).toEqual([]);
    // On a part that takes no focus itself.
    await completion(page).locator(".merge-row").click({ position: { x: 4, y: 4 } });
    await expect(pane).toBeFocused();
    await expect(merge).toBeDisabled();
    await page.keyboard.press(mergeKeys);
    await expect(dialog).toHaveCount(0);
    expect(await presses()).toEqual([]);
  });

  await test.step("one press asks the agent once, and the review keeps the focus", async () => {
    await reopenReview(octave);
    await expect(ask).toBeEnabled();
    await octave.screenshot("review-keyboard-conflict");
    const requests = () => agents.claudes.flatMap(({ received }) => received).filter(({ text }) => text.includes("Do not push or switch branches."));
    await page.keyboard.down("ControlOrMeta");
    await page.keyboard.down("Shift");
    await page.keyboard.down("C");
    await page.keyboard.down("C");
    await page.keyboard.up("C");
    await page.keyboard.up("Shift");
    await page.keyboard.up("ControlOrMeta");
    expect(await presses()).toEqual(["C"]);
    await work(agents, "Do not push or switch branches.", (checkout) => {
      expect(() => git(checkout, "merge", "main")).toThrow();
      commit(checkout, pages("both"), "Merge main");
    });
    expect(requests()).toHaveLength(1);
    await expect(notice).toHaveCount(0);
    await expect(pane).toBeFocused();
    await page.keyboard.press(askKeys);
    expect(await presses()).toEqual([]);
  });

  await test.step("a merge is still confirmed first, and an open dialog takes no keys", async () => {
    await button(page, "Direct local merge").click();
    await expect(merge).toBeEnabled();
    const target = head(root);
    // Right after the destination was chosen, too.
    await field(page, "Destination").focus();
    await page.keyboard.press(mergeKeys);
    await expect(dialog).toBeVisible();
    expect(await presses()).toEqual(["M"]);
    await page.keyboard.press(mergeKeys);
    await dialog.getByRole("textbox", { name: "Commit message" }).focus();
    await page.keyboard.press(mergeKeys);
    expect(await presses()).toEqual([]);
    await button(dialog, "Cancel").click();
    expect(head(root)).toBe(target);
  });

  await test.step("edits that are not committed have the same key", async () => {
    write(folder, { "src/price.ts": "export const price = 5;\n" });
    await expect(button(page, "1 file with uncommitted changes")).toBeVisible();
    for (const width of [770, 490, 360, 280]) {
      await resize(width);
      expect((await row.boundingBox())!.height).toBeLessThan(60);
      await expect(button(page, "Ask agent to commit")).toBeInViewport({ ratio: 1 });
      await capture(`uncommitted-${width}`);
    }
    await field(page, "Destination").focus();
    await page.keyboard.press(askKeys);
    expect(await presses()).toEqual(["C"]);
    await work(agents, (received) => received.includes("Commit the listed changes on "), (checkout) => void commit(checkout, {}, "Set the price"));
    await expect(notice).toHaveCount(0);
  });

  await test.step("other systems show and take Control", async () => {
    commit(root, pages("again"));
    await expect(toggle).toBeVisible();
    await page.addInitScript(`Object.defineProperty(navigator, "platform", { get: () => "Win32" })`);
    await page.reload();
    if (!(await completion(page).isVisible())) await openReview(octave);
    await expect(ask.locator("kbd")).toHaveText("Ctrl+Shift+C");
    await expect(ask).toHaveAttribute("aria-keyshortcuts", "Control+Shift+C");
    for (const width of [770, 490, 360, 280]) {
      await expectFits(width);
      await capture(`control-${width}`);
    }
    await page.evaluate(`window.presses = []; document.addEventListener("click", ({ target, detail }) => { const button = target.closest("[data-shortcut]"); if (button && !detail) presses.push(button.dataset.shortcut); }, true)`);
    await toggle.focus();
    await page.keyboard.press("Meta+Shift+C");
    expect(await presses()).toEqual([]);
    await page.keyboard.press("Control+Shift+C");
    expect(await presses()).toEqual(["C"]);
    await expect(button(page, "Agent working")).toBeVisible();
    const bar = completion(page).locator(".merge-row");
    const expectBarFits = async (name: string) => {
      for (const width of [770, 490, 360, 280]) {
        await resize(width);
        // Beside each other, once the label of a regular merge has folded away.
        await expect.poll(() => bar.evaluate((element) => {
          const boxes = [".branch-info svg", ".field", ".agent-info", ".primary"].map((part) => element.querySelector(part).getBoundingClientRect());
          return boxes.slice(1).every(({ left }, index) => boxes[index].right <= left);
        })).toBe(true);
        await expect(bar.locator(".primary")).toBeInViewport({ ratio: 1 });
        await capture(`${name}-${width}`);
      }
    };
    await expectBarFits("working-squash");
    await page.evaluate(async () => {
      const { octave: bridge } = globalThis as unknown as Window;
      const { id, delivery } = (await bridge.getWorkspace()).repositories[0]!;
      await bridge.completion.saveDelivery(id, { ...delivery!, method: "merge" });
    });
    await expect(button(page, "Merge into main")).toHaveText("Mergeinto mainCtrl+Shift+M");
    await expectBarFits("working-merge");
  });
  await octave.quit();
});

/** Starts the work on one message, and leaves its end to the test. */
async function start(agents: StandInAgents, end: string) {
  const claude = await agents.claude(end);
  const message = await claude.message(1);
  claude.takes(message);
  claude.init();
  return { folder: claude.folder, finish: () => {
    claude.says("Done.");
    claude.result([message], 200);
    claude.idle();
  } };
}
const setHidden = (page: Page, hidden: boolean) => page.evaluate(`Object.defineProperty(document, "hidden", { value: ${hidden}, configurable: true }), document.dispatchEvent(new Event("visibilitychange"))`);
const turnRefs = (root: string) => git(root, "for-each-ref", "--format=%(refname)", "refs/octave/turns").split("\n").filter(Boolean);

test("each turn keeps its own changes in the review, until the merge", async ({ lab, agents }) => {
  test.setTimeout(240_000);
  const root = createShop(lab);
  const octave = await open(lab, agents, root);
  const { page } = octave;
  const scope = page.getByRole("group", { name: "Review scope" });
  const summaries = page.locator(".turn-changes");
  const files = tree(page).getByRole("button", { name: /\.ts/ });
  const diff = page.locator(".code-pane");
  const send = async (text: string) => {
    await octave.message.fill(text);
    await octave.message.press("ControlOrMeta+Enter");
  };

  await test.step("the summary under the reply opens the review at its turn", async () => {
    await openQuickFix(octave, "Raise the price");
    await startImplementation(page);
    await work(agents, "Raise the price", (folder) => write(folder, { "src/price.ts": "export const price = 2;\n", "src/search.ts": "export const search = true;\nexport const limit = 5;\n" }));
    await expect(summaries).toHaveText(["2 files changed +3 −1"]);
    await summaries.click();
    await expect(summaries).toHaveAttribute("aria-pressed", "true");
    await expect(field(page, "Changes to review")).toHaveText("Turn 1 · Raise the price");
    await expect(scope).toContainText("2 files+3 −1");
    await expect(files).toHaveCount(2);
    await tree(page).getByRole("button", { name: /^price/ }).click();
    await expect(diff).toContainText("price = 2;");
    await octave.screenshot("turns-01-first");
  });

  let second!: Awaited<ReturnType<typeof start>>;
  await test.step("while the agent works, the tree follows and the open diff stays", async () => {
    await send("Remove the name");
    second = await start(agents, "Remove the name");
    await field(page, "Changes to review").click();
    await page.getByRole("option", { name: /^Turn 2 · Remove the name/ }).click();
    await expect(page.getByText("This turn has not changed a file yet.")).toBeVisible();
    write(second.folder, { "src/price.ts": "export const price = 3;\n" });
    await expect(files).toHaveCount(1);
    await expect(diff).toContainText("price = 3;");
    write(second.folder, { "src/price.ts": "export const price = 4;\n", "src/undone.ts": "export {};\n" });
    await expect(files).toHaveCount(2);
    await expect(button(page, "Show the latest")).toBeVisible();
    await expect(diff).toContainText("price = 3;");
    await octave.screenshot("turns-02-working");
    await button(page, "Show the latest").click();
    await expect(diff).toContainText("price = 4;");
    await expect(diff).toContainText("price = 2;");
    await expect(diff).not.toContainText("price = 1;");
  });

  await test.step("hidden, the review rests, and the end of the turn still counts", async () => {
    await setHidden(page, true);
    rmSync(join(second.folder, "src/undone.ts"));
    rmSync(join(second.folder, "src/name.ts"));
    write(second.folder, { "src/added.ts": "export const added = true;\n" });
    second.finish();
    await expect(summaries).toHaveText(["2 files changed +3 −1", "3 files changed +2 −2"]);
    await expect(files).toHaveText([/^price/, /^undone/]);
    await setHidden(page, false);
    await expect(files).toHaveText([/^added/, /^name/, /^price/]);
    await expect(scope).toContainText("3 files+2 −2");
    await expect(button(page, "Show the latest")).toHaveCount(0);
    await tree(page).getByRole("button", { name: /^name/ }).click();
    await expect(diff).toContainText('name = "Shop"');
    await tree(page).getByRole("button", { name: /^added/ }).click();
    await expect(diff).toContainText("added = true");
    await tree(page).getByRole("button", { name: /^price/ }).click();
    await octave.screenshot("turns-03-second");
  });

  await test.step("switching turns changes the tree and the diff, and all changes come back", async () => {
    // The completion row above the picker updates independently after the review resumes.
    await expect(completion(page)).toContainText("4 files have changes that are not committed");
    await choose(page, "Changes to review", "Turn 1 · Raise the price");
    await expect(files).toHaveText([/^price/, /^search/]);
    await expect(diff).toContainText("price = 2;");
    await expect(diff).toContainText("price = 1;");
    await expect(diff).not.toContainText("price = 4;");
    await field(page, "Changes to review").click();
    await octave.screenshot("turns-04-choice");
    await page.getByRole("option", { name: "All changes" }).click();
    await expect(files).toHaveCount(4);
    await expect(diff).toContainText("price = 4;");
    await expect(diff).toContainText("price = 1;");
    await octave.screenshot("turns-05-all");
    await resize(octave, 760, 600);
    await choose(page, "Changes to review", "Turn 2 · Remove the name");
    await expect(scope).toContainText("3 files+2 −2");
    await expect(scope.locator(".turn-totals")).toBeInViewport({ ratio: 1 });
    await expect(diff).toContainText("price = 2;");
    await octave.screenshot("turns-06-narrow");
    await resize(octave, 1340, 808);
  });

  await test.step("a refused merge keeps the turns, and a merge lets go of them", async () => {
    await button(page, "Direct local merge").click();
    write(root, { "notes.txt": "mine\n" });
    await expect(button(page, "Merge into main")).toBeDisabled();
    expect(turnRefs(root)).toHaveLength(4);
    await choose(page, "Changes to review", "Turn 1 · Raise the price");
    await expect(files).toHaveCount(2);
    rmSync(join(root, "notes.txt"));
    await page.getByRole("checkbox", { name: "Remove the worktree after a merge" }).uncheck();
    await button(page, "Merge into main").click();
    await button(page, "Commit and merge").click();
    await expect(outcome(page)).toContainText("Merged into main");
    await expect(summaries).toHaveCount(0);
    await expect(scope).toHaveCount(0);
    await expect(files).toHaveCount(4);
    await expect(diff).toContainText("price = 4;");
    await expect.poll(() => turnRefs(root)).toEqual([]);
    await octave.screenshot("turns-07-merged");
  });
  await octave.quit();
});

test("a late merge result cannot replace the working copy of the same file", async ({ lab, agents }) => {
  const octave = await open(lab, agents, createShop(lab));
  await openQuickFix(octave, "Update price");
  await startImplementation(octave.page);
  const { folder } = await work(agents, "Update price", (checkout) => {
    commit(checkout, { "src/price.ts": "export const price = 2;\n" });
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  const page = await openReview(octave);
  await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      const result = await original(event, input);
      if (input.type === "completion.file") await new Promise(resolve => ipcMain.once("release-result", resolve));
      return result;
    });
  });
  await button(page, "Merge result").click();
  await expect(page.getByRole("status", { name: "Loading diff" })).toBeVisible();
  await expect.poll(() => octave.app.evaluate(({ ipcMain }) => ipcMain.listenerCount("release-result"))).toBe(1);
  write(folder, { "src/price.ts": "export const price = 3;\n" });
  await button(page, "Since launch").click();
  await expect(page.getByTestId("code")).toContainText("price = 3");
  await octave.app.evaluate(({ ipcMain }) => ipcMain.emit("release-result"));
  await expect(page.locator('.review .opal[data-active="true"]')).toHaveCount(0);
  await expect(page.getByTestId("code")).toContainText("price = 3");
});

/** Keeps the answers of these commands back until they are let go, and counts the ones that are kept. */
async function holdAnswers({ app }: Instance) {
  await app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const gate = { held: [] as string[], failed: [] as string[], answered: [] as string[], waiting: [] as { type: string; go: () => void }[] };
    Object.assign(globalThis, { gate });
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      if (gate.failed.includes(input.type)) throw new Error("No answer");
      const result = await original(event, input);
      if (gate.held.includes(input.type)) await new Promise<void>((go) => gate.waiting.push({ type: input.type, go }));
      gate.answered.push(input.type);
      return result;
    });
  });
  const set = (held: string[], failed: string[] = []) => app.evaluate((_, next) => {
    const { gate } = globalThis as any;
    Object.assign(gate, next, { answered: [] });
    for (const answer of gate.waiting.filter(({ type }: { type: string }) => !next.held.includes(type))) answer.go();
    gate.waiting = gate.waiting.filter(({ type }: { type: string }) => next.held.includes(type));
  }, { held, failed });
  const answered = (type: string) => app.evaluate((_, name) => (globalThis as any).gate.answered.filter((one: string) => one === name).length as number, type);
  const waiting = (type: string) => app.evaluate((_, name) => (globalThis as any).gate.waiting.filter((one: { type: string }) => one.type === name).length as number, type);
  return { set, answered, waiting };
}

/** Notes in every frame where the toolbar and the first line stand. The merge controls once arrived later and pushed the diff down (1dedbfc2). */
const watchPlaces = (page: Page) => page.evaluate(`(() => {
  const places = { toolbar: [], line: [] };
  window.places = places;
  const look = () => {
    if (window.places !== places) return;
    for (const [name, selector] of [["toolbar", ".review .toolbar"], ["line", ".review .code .line"]]) {
      const top = document.querySelector(selector)?.getBoundingClientRect().top;
      if (top !== undefined && !(Math.abs(places[name].at(-1) - top) <= 1)) places[name].push(top);
    }
    requestAnimationFrame(look);
  };
  look();
})()`);
const placesOf = (page: Page) => page.evaluate("window.places") as Promise<{ toolbar: number[]; line: number[] }>;
/** Between the rows above the diff. */
const gapsOf = (page: Page) => page.locator(".review").evaluate((review) => {
  const rows = [...review.children].map((row: any) => row.getBoundingClientRect()).filter(({ height }) => height > 0);
  return rows.slice(1).map((row, index) => Math.round(row.top - rows[index].bottom));
});

test("the first diff waits for the merge controls, and then stays where it is", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const octave = await open(lab, agents, createShop(lab), "squash");
  await openQuickFix(octave, "Current prices");
  await button(octave.page, "Start").click();
  const { folder } = await work(agents, "Current prices", (checkout) => {
    commit(checkout, { "src/price.ts": "export const price = 2;\n" });
    write(checkout, { "src/name.ts": "export const name = \"Store\";\n" });
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  const page = await openReview(octave);
  /** A slow look is followed by a long rest, which the focus ends. */
  const lookAgain = () => page.evaluate("window.dispatchEvent(new Event('focus'))");
  // The first look can still meet the agent, which lets go of the checkout a moment after its reply.
  await expect(async () => {
    await lookAgain();
    await expect(button(page, "Direct local merge")).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 40_000 });
  await button(page, "Direct local merge").click();
  await expect(button(page, "Squash and merge into main")).toBeVisible();
  const close = () => button(page, "Close review").click().then(() => expect(page.locator(".review")).toHaveCount(0));
  await close();

  const review = page.locator(".review");
  const loading = page.getByRole("status", { name: "Loading review" });
  const toolbar = review.locator(".toolbar");
  const line = page.getByTestId("code").locator(".line").first();
  const warning = button(page, "1 file with uncommitted changes");
  const cleanup = page.getByRole("checkbox", { name: "Remove the worktree after a merge" });
  const gate = await holdAnswers(octave);
  /** The size of the approved mockup. */
  const capture = async (name: string) => {
    await page.locator(".review-pane").evaluate((pane) => Object.assign(pane.style, { width: "510px", minWidth: "0" }));
    await octave.screenshot(name);
  };
  const expectStable = async () => {
    // A later look changes nothing either.
    const seen = await gate.answered("completion.look");
    await lookAgain();
    await expect.poll(() => gate.answered("completion.look")).toBeGreaterThan(seen);
    const { toolbar: toolbars, line: lines } = await placesOf(page);
    expect(toolbars).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect((await gapsOf(page)).every((gap) => Math.abs(gap) <= 1)).toBe(true);
  };
  const openHeld = async (held: string, other: string) => {
    await gate.set([held]);
    await watchPlaces(page);
    await button(page, "Review").click();
    await expect.poll(() => gate.answered(other)).toBeGreaterThan(0);
    await expect.poll(() => gate.waiting(held)).toBeGreaterThan(0);
    await expect(loading).toBeVisible();
    await expect(review).toHaveAttribute("aria-busy", "true");
    await expect(toolbar).toHaveCount(0);
    expectNear(await gapsOf(page), [0]);
  };

  await test.step("a slow merge preview, with edits that are not committed", async () => {
    await openHeld("completion.look", "review.file");
    await gate.set([]);
    await expect(line).toBeVisible();
    await expect(warning).toBeVisible();
    await expect(cleanup).toBeVisible();
    await expect(loading).toHaveCount(0);
    await expectStable();
    await capture("review-layout-02-uncommitted");
  });

  await test.step("later looks leave the diff alone, however slow they are", async () => {
    await gate.set(["completion.look", "review.files"]);
    await lookAgain();
    await expect.poll(() => gate.waiting("completion.look")).toBe(1);
    await expect.poll(() => gate.waiting("review.files")).toBe(1);
    await page.waitForTimeout(400);
    await expect(line).toBeVisible();
    await expect(review.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(loading).toHaveCount(0);
    await gate.set([]);
    await close();
  });

  await test.step("a slow merge preview, with everything committed", async () => {
    git(folder, "add", "--all");
    git(folder, "commit", "--quiet", "--message", "Rename the shop");
    await openHeld("completion.look", "review.file");
    await capture("review-layout-01-loading");
    await gate.set([]);
    await expect(line).toBeVisible();
    await expect(cleanup).toBeVisible();
    await expect(warning).toHaveCount(0);
    await expectStable();
    await capture("review-layout-03-committed");
    await close();
  });

  await test.step("a slow diff", async () => {
    await openHeld("review.file", "completion.look");
    await gate.set([]);
    await expect(line).toBeVisible();
    await expectStable();
    await close();
  });

  await test.step("a merge preview that fails", async () => {
    await gate.set([], ["completion.look"]);
    await button(page, "Review").click();
    await expect(line).toBeVisible();
    await expect(completion(page)).toHaveCount(0);
    await expect(loading).toHaveCount(0);
    await capture("review-layout-04-preview-failed");
  });
  await octave.quit();
});

const draft = (message: string) => (_: string, claude: FakeClaude) => claude.callTool("octave", "draft_squash_message", { message });
const parentsOf = (root: string) => git(root, "rev-list", "--parents", "-1", "HEAD").trim().split(" ").slice(1);
const worktreeNote = "After the merge, the worktree and its ignored files are removed.";
const squashDialog = (page: Page) => page.getByRole("dialog", { name: "Squash and merge" });

test("a squash is reviewed with the message of the agent, and becomes one commit", async ({ lab, agents }) => {
  test.setTimeout(240_000);
  const root = createShop(lab);
  commit(root, { "AGENTS.md": "Use Conventional Commits.\n" }, "docs: say how to commit");
  const octave = await open(lab, agents, root, "squash");
  const { page } = octave;
  await openQuickFix(octave, "Review line counts");
  await startImplementation(page);
  const { folder } = await work(agents, "Review line counts", async (checkout, claude) => {
    commit(checkout, { "src/price.ts": "export const price = 2;\n" }, "Try it");
    commit(checkout, { "src/count.ts": "export const count = 1;\n" }, "Again");
    commit(checkout, { "src/count.ts": "export const count = 2;\n" }, "And again");
    await draft("feat(review): show line counts for changed files")(checkout, claude);
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  await openReview(octave);
  await button(page, "Direct local merge").click();
  const opener = button(page, "Squash and merge into main");
  const dialog = squashDialog(page);
  const message = dialog.getByRole("textbox", { name: "Commit message" });
  const confirm = button(dialog, "Squash into main");
  const target = head(root);
  const source = head(folder);
  await expect(opener).toBeEnabled();
  await expect(completion(page)).toContainText("3 commits → 1 commit · 2 files");
  await expect(button(page, "Merge into main")).toHaveCount(0);

  await test.step("the prepared message is there without another request", async () => {
    await page.locator(".review-pane").evaluate((pane) => Object.assign(pane.style, { position: "fixed", inset: "0 0 0 auto", width: "780px", maxWidth: "none" }));
    await octave.screenshot("squash-01-review");
    for (const width of [493, 360]) {
      await page.locator(".review-pane").evaluate((pane, size) => { (pane as unknown as { style: { width: string } }).style.width = `${size}px`; }, width);
      await expect(opener).toBeInViewport({ ratio: 1 });
      await expect(completion(page).getByRole("checkbox")).toBeInViewport({ ratio: 1 });
      expect(await completion(page).evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBeLessThanOrEqual(0);
      await octave.screenshot(`squash-01-review-${width}`);
    }
    await page.locator(".review-pane").evaluate((pane) => { (pane as unknown as { style: { width: string } }).style.width = "780px"; });
    const known = agents.claudes.length;
    await opener.click();
    await expect(message).toHaveValue("feat(review): show line counts for changed files");
    await expect(dialog).toContainText("3 commits across 2 files will become one commit on main.");
    await expect(button(dialog, "Cancel")).toBeFocused();
    // Room for more than a subject line.
    expect((await message.boundingBox())!.height).toBeGreaterThan(100);
    await expect(dialog.getByRole("button", { name: /uncommitted/ })).toHaveCount(0);
    await expect(dialog).toContainText(worktreeNote);
    await octave.screenshot("squash-02-dialog");
    await message.fill("");
    await expect(confirm).toBeDisabled();
    await message.press("ControlOrMeta+Enter");
    await expect(dialog).toBeVisible();
    await message.fill("feat(review): count the lines");
    await button(dialog, "Cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeEnabled();
    expect([head(root), head(folder)]).toEqual([target, source]);
    await opener.click();
    await expect(message).toHaveValue("feat(review): count the lines");
    expect(agents.claudes).toHaveLength(known);
  });

  const generation = dialog.locator(".generation");
  const pattern = () => dialog.locator("canvas").evaluate((canvas) => (canvas as unknown as { toDataURL(): string }).toDataURL());

  await test.step("another draft comes from a request of its own, and a failed one keeps the words", async () => {
    const answer = async (index: number, text: string, isSoft: boolean, during?: () => Promise<void>) => {
      await page.emulateMedia({ reducedMotion: isSoft ? "no-preference" : "reduce" });
      const before = await dialog.boundingBox();
      await button(dialog, "Regenerate").click();
      const requests = () => agents.claudes.filter(({ received }) => received[0]?.text.includes("<approved-scope>"));
      await expect.poll(() => requests().length).toBe(index);
      const claude = requests().at(-1)!;
      const [request] = claude.received;
      claude.takes(request!);
      claude.init();
      await expect(dialog.getByRole("status")).toHaveText("Drafting message…");
      await expect(button(dialog, "Drafting")).toBeDisabled();
      await expect(message).toBeDisabled();
      await expect(confirm).toBeDisabled();
      await expect(generation).toBeVisible();
      expectNear(await dialog.boundingBox(), before);
      await octave.screenshot(`squash-03-drafting-${index}`);
      await during?.();
      claude.says(text);
      claude.result([request!], 100);
      claude.idle();
      await expect(generation).toBeHidden();
      await expect(dialog.getByRole("status")).toHaveText("");
      await expect(button(dialog, "Regenerate")).toBeEnabled();
      return request!.text;
    };
    const failed = (await dialog.boundingBox())!;
    await answer(1, "I cannot do that.", true, async () => {
      const first = await pattern();
      await expect.poll(pattern).not.toBe(first);
    });
    await expect(dialog.getByRole("alert")).toContainText("The message was not drafted.");
    await expect(message).toHaveValue("feat(review): count the lines");
    // The error takes its room from the field.
    expectNear(await dialog.boundingBox(), failed);
    await octave.screenshot("squash-04-failed");
    const prompt = await answer(2, '{"message":"feat(review): display changed lines per file"}', false, async () => {
      // The person asked for no motion.
      const still = await pattern();
      await page.waitForTimeout(200);
      expect(await pattern()).toBe(still);
    });
    expect(prompt).toContain("Use Conventional Commits.");
    // A dialog that is opened during the request has no words yet, as with a first draft.
    await answer(3, '{"message":"feat(review): display changed lines per file"}', true, async () => {
      await button(dialog, "Cancel").click();
      await expect(dialog).toHaveCount(0);
      await opener.click();
      await expect(dialog.getByRole("status")).toHaveText("Drafting message…");
      await expect(message).toHaveValue("");
      await expect(generation).toBeVisible();
      await octave.screenshot("squash-03-drafting-first");
    });
    await page.emulateMedia({ reducedMotion: null });
    await expect(message).toHaveValue("feat(review): display changed lines per file");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
  });

  await test.step("the field can still be made higher", async () => {
    const area = dialog.locator(".message-draft");
    const { x, y, width, height } = (await area.boundingBox())!;
    const tall = (await message.boundingBox())!.height;
    await page.mouse.move(x + width - 4, y + height - 4);
    await page.mouse.down();
    await page.mouse.move(x + width - 4, y + height + 36, { steps: 4 });
    await page.mouse.up();
    expect((await message.boundingBox())!.height).toBeGreaterThan(tall + 20);
    await area.evaluate((element) => element.removeAttribute("style"));
  });

  await test.step("it fits the smallest window", async () => {
    await resize(octave, 760, 480);
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await octave.screenshot("squash-05-smallest");
    await resize(octave, 1340, 808);
  });

  const moved = commit(root, { "src/theirs.ts": "export {};\n" }, "feat: add theirs");
  await test.step("a destination that moved meanwhile is looked at again", async () => {
    await expect(dialog.getByRole("alert")).toContainText("The review changed.");
    await expect(confirm).toBeDisabled();
    await octave.screenshot("squash-06-changed");
    await button(dialog, "Cancel").click();
    await expect(completion(page)).toContainText("main advanced by 1 commit");
    await opener.click();
    await expect(message).toHaveValue("feat(review): display changed lines per file");
  });

  await test.step("one commit on top of the destination, with the words on screen", async () => {
    await message.fill("feat(review): display changed lines\n\nPer file.");
    await message.press("ControlOrMeta+Enter");
    await expect(outcome(page)).toContainText(/Merged into main · \w{7}/);
    await expect(outcome(page)).toContainText("The worktree was removed.");
    expect(parentsOf(root)).toEqual([moved]);
    expect(git(root, "log", "-1", "--format=%B").trim()).toBe("feat(review): display changed lines\n\nPer file.");
    expect(git(root, "diff", "--name-only", "HEAD^", "HEAD").trim().split("\n")).toEqual(["src/count.ts", "src/price.ts"]);
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(existsSync(folder)).toBe(false);
    await octave.screenshot("squash-07-merged");
  });
  await octave.quit();
});

test("both merge dialogs fold the uncommitted files into one row", async ({ lab, agents }) => {
  test.setTimeout(240_000);
  const root = createShop(lab);
  const octave = await open(lab, agents, root, "squash");
  const { page } = octave;
  await openQuickFix(octave, "Add a basket");
  await startImplementation(page);
  const files = [
    "apps/web/src/main/window.ts", "apps/web/src/renderer/basket.tsx", "apps/web/src/renderer/totals/total.css", "apps/web/src/renderer/totals/total.tsx",
    "packages/prices/src/index.ts", "packages/prices/src/rounding.ts", "packages/prices/test/rounding.test.ts", "tools/check.ts", "tools/seed.ts", "NOTES.md",
  ];
  const { folder } = await work(agents, "Add a basket", async (checkout, claude) => {
    write(checkout, Object.fromEntries(files.map((file) => [file, "new\n"])));
    await draft("feat(basket): show the total of a basket\n\nRound prices once, at the end.")(checkout, claude);
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  await openReview(octave);
  await button(page, "Direct local merge").click();

  const list = (dialog: Locator) => dialog.getByRole("list", { name: "Uncommitted files by folder" });
  const rows = (dialog: Locator) => list(dialog).getByRole("button");
  const expectFolded = async (dialog: Locator, count: number) => {
    const toggle = button(dialog, `Includes ${count} uncommitted files`);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(list(dialog)).toBeHidden();
    await expect(dialog.getByText(worktreeNote)).toBeInViewport({ ratio: 1 });
    return toggle;
  };

  const squash = squashDialog(page);
  const confirm = button(squash, "Squash into main");
  await test.step("the rows of the folders open to the rest of each path", async () => {
    await button(page, "Squash and merge into main").click();
    await expect(confirm).toBeEnabled();
    const toggle = await expectFolded(squash, 10);
    await expect(button(squash, "Cancel")).toBeFocused();
    await octave.screenshot("merge-files-01-squash");
    await toggle.click();
    await expect(rows(squash)).toHaveText(["apps/web4", "packages/prices3", "tools2", "Top level1"]);
    for (const row of await rows(squash).all()) await expect(row).toHaveAttribute("aria-expanded", "false");
    await expect(squash.getByText("Includes staged, unstaged and new files, but no ignored ones. If the merge fails, their commit stays on")).toBeVisible();
    await expect(squash.locator("code")).toHaveText(git(folder, "branch", "--show-current").trim());
    await octave.screenshot("merge-files-02-open");
    await rows(squash).first().click();
    await expect(squash.getByRole("listitem").filter({ hasText: /^src/ }).filter({ visible: true })).toHaveText(["src/main/window.ts", "src/renderer/basket.tsx", "src/renderer/totals/total.css", "src/renderer/totals/total.tsx"]);
    await octave.screenshot("merge-files-03-folder");
  });

  await test.step("an edit meanwhile needs another look, and mixed edits a confirmation", async () => {
    git(folder, "add", "NOTES.md");
    write(folder, { "NOTES.md": "newer\n" });
    await expect(squash.getByRole("alert")).toContainText("The review changed.");
    await expect(confirm).toBeDisabled();
    await button(squash, "Cancel").click();
    await button(page, "Squash and merge into main").click();
    await expectFolded(squash, 10);
    const consent = squash.getByRole("checkbox", { name: /Use the working copies/ });
    await expect(consent).toBeInViewport({ ratio: 1 });
    // The prepared message was for the files as they were.
    await expect(squash.getByRole("status")).toHaveText("Drafting message…");
    await octave.screenshot("merge-files-04-drafting");
    const requests = () => agents.claudes.filter(({ received }) => received[0]?.text.includes("<approved-scope>"));
    await expect.poll(() => requests().length).toBe(1);
    const [claude] = requests();
    const [request] = claude!.received;
    claude!.takes(request!);
    claude!.init();
    claude!.says('{"message":"feat(basket): add notes about the total"}');
    claude!.result([request!], 100);
    claude!.idle();
    await expect(squash.getByRole("textbox", { name: "Commit message" })).toHaveValue("feat(basket): add notes about the total");
    await expect(button(squash, "Regenerate")).toBeEnabled();
    await expect(confirm).toBeDisabled();
    await octave.screenshot("merge-files-04-mixed");
    await resize(octave, 760, 480);
    await expect(consent).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await octave.screenshot("merge-files-05-smallest");
    await resize(octave, 1340, 808);
    await consent.check();
    await expect(confirm).toBeEnabled();
    await consent.uncheck();
    await expect(confirm).toBeDisabled();
    await button(squash, "Cancel").click();
  });

  await test.step("a merge that keeps all commits folds them in the same way, and says how many it does not name", async () => {
    write(folder, Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`packages/samples/data/${String(index).padStart(3, "0")}.txt`, "sample\n"])));
    await page.evaluate(async (delivery) => {
      const { octave: bridge } = globalThis as unknown as Window;
      await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, delivery);
    }, { ...defaultDelivery, mode: "local" as const, method: "merge" as const });
    await expect(completion(page)).toContainText("110 files with uncommitted changes");
    await button(page, "Merge into main").click();
    const dialog = page.getByRole("dialog", { name: "Commit and merge" });
    const toggle = await expectFolded(dialog, 110);
    await expect(dialog.getByRole("checkbox", { name: /Use the working copies/ })).toBeInViewport({ ratio: 1 });
    await expect(button(dialog, "Commit and merge")).toBeDisabled();
    await octave.screenshot("merge-files-06-commit");
    await toggle.click();
    await expect(list(dialog).getByRole("listitem").filter({ visible: true }).last()).toHaveText("And 10 more");
    expect((await rows(dialog).locator("small").allTextContents()).reduce((sum, amount) => sum + Number(amount), 0)).toBe(100);
    await octave.screenshot("merge-files-07-commit-open");
    write(folder, { "NOTES.md": "newest\n" });
    await expect(dialog.getByRole("alert")).toContainText("The review changed.");
    await expect(button(dialog, "Commit and merge")).toBeDisabled();
    await octave.screenshot("merge-files-08-changed");
    await button(dialog, "Cancel").click();
  });

  await test.step("nothing says that a worktree goes when it stays", async () => {
    await page.getByRole("checkbox", { name: "Remove the worktree after a merge" }).uncheck();
    await button(page, "Merge into main").click();
    const dialog = page.getByRole("dialog", { name: "Commit and merge" });
    await expect(button(dialog, "Includes 110 uncommitted files")).toBeVisible();
    await expect(dialog).not.toContainText(worktreeNote);
    await button(dialog, "Cancel").click();
  });
  await octave.quit();
});

test("each repository keeps its own merge method, and edits without a commit join a squash", async ({ lab, agents }) => {
  test.setTimeout(240_000);
  const root = createShop(lab);
  let octave = await open(lab, agents, root, "squash");
  const settings = async () => {
    await button(octave.page, "Octave menu").click();
    await button(octave.page, "Project settings").click();
    await octave.page.locator(".delivery summary").first().click();
  };
  // Without the path of the repository above them.
  const shotFields = async (name: string) => {
    if (process.env["OCTAVE_SCREENSHOTS"]) await octave.page.locator(".delivery").first().screenshot({ path: join(process.env["OCTAVE_SCREENSHOTS"], `${name}.png`), animations: "disabled" });
  };
  const saved = () => expect(octave.page.getByText("Saved", { exact: true })).toBeVisible();
  await test.step("a new repository squashes, and a choice survives a restart", async () => {
    await settings();
    const method = () => field(octave.page, "Merge method");
    await expect(method()).toHaveText("Squash into one commit");
    await method().scrollIntoViewIfNeeded();
    await shotFields("squash-10-settings");
    await choose(octave.page, "Merging", "Manual");
    await expect(method()).toHaveCount(0);
    await choose(octave.page, "Merging", "Direct local merge");
    await choose(octave.page, "Merge method", "Keep all commits");
    await saved();
    await shotFields("squash-11-settings-keep");
    await octave.quit();
    octave = await open(lab, agents);
    await settings();
    await expect(method()).toHaveText("Keep all commits");
    await choose(octave.page, "Merge method", "Squash into one commit");
    await saved();
  });

  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await openQuickFix(octave, "Raise the price");
  await startImplementation(page);
  const { folder } = await work(agents, "Raise the price", async (checkout, claude) => {
    write(checkout, { "src/price.ts": "export const price = 2;\n" });
    await draft("Raise the price")(checkout, claude);
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  await openReview(octave);
  const target = head(root);
  await button(page, "Squash and merge into main").click();
  const dialog = squashDialog(page);
  await expect(dialog.getByRole("textbox", { name: "Commit message" })).toHaveValue("Raise the price");
  await expect(button(dialog, "Includes 1 uncommitted file")).toHaveAttribute("aria-expanded", "false");
  await octave.screenshot("squash-12-uncommitted");
  await button(dialog, "Squash into main").click();
  await expect(outcome(page)).toContainText("Merged into main");
  expect(parentsOf(root)).toEqual([target]);
  expect(git(root, "log", "-1", "--format=%s").trim()).toBe("Raise the price");
  expect(git(root, "show", "HEAD:src/price.ts")).toContain("price = 2");
  await expect.poll(() => existsSync(folder)).toBe(false);
  await octave.quit();
});

const reviewTab = (page: Page, name: "Changes" | "Commits") => page.getByRole("tablist", { name: "Review" }).getByRole("tab", { name });
const commitSubjects = (page: Page) => page.locator(".commit-row .subject");
const commitDetails = (page: Page) => page.getByRole("complementary", { name: "Commit details" });
/** The review at the width of a mockup. */
const setReviewWidth = (page: Page, width: number) => page.locator(".review-pane").evaluate((pane, size) => Object.assign(pane.style, { width: `${size}px`, minWidth: "0" }), width);

test("the commits have a tab of their own, which leaves the changes as they were", async ({ lab, agents }) => {
  test.setTimeout(180_000);
  const root = createShop(lab);
  const start = head(root).slice(0, 7);
  const octave = await open(lab, agents, root);
  await openQuickFix(octave, "Raise the price");
  await startImplementation(octave.page);
  const { folder } = await work(agents, "Raise the price", (checkout) => {
    commit(checkout, { "src/price.ts": "export const price = 2;\n" }, "Raise the price");
    commit(checkout, { "src/name.ts": "export const name = \"Store\";\n", "src/tax.ts": "export const tax = 1;\n" }, "Rename the shop");
  });
  await expect(octave.reply.last()).toHaveText("Done.");
  // Main moves on, and the branch takes that in. The commit itself is no work of the branch.
  commit(root, { "src/other.ts": "export {};\n" }, "Work on main");
  git(folder, "merge", "--quiet", "--no-edit", "main");
  const page = await openReview(octave);
  const code = page.getByTestId("code");
  const note = page.locator(".code-comment textarea");
  const asked: string[] = await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const types: string[] = [];
    Object.assign(globalThis, { askedTypes: types });
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => {
      types.push(input.type);
      return original(event, input);
    });
    return types;
  });
  expect(asked).toEqual([]);

  await test.step("it opens on the changes, with the number of commits beside them", async () => {
    await expect(reviewTab(page, "Changes")).toHaveAttribute("aria-selected", "true");
    await expect(reviewTab(page, "Commits")).toHaveText("Commits3");
    await expect(code).toBeVisible();
    await expect(commitSubjects(page).first()).toBeHidden();
    await setReviewWidth(page, 800);
    await octave.screenshot("commits-01-changes");
  });

  await test.step("the graph has the commits of the branch alone, and the details of a chosen one", async () => {
    await tree(page).getByRole("button", { name: /^price/ }).click();
    await code.locator(".line.new .number").last().click();
    await note.fill("Why two?");
    await reviewTab(page, "Commits").click();
    await expect(commitSubjects(page)).toHaveText([/^Merge branch 'main'/, "Rename the shop", "Raise the price"]);
    await expect(page.locator(".commit-row.start")).toHaveText(new RegExp(`^Started from main${start}`));
    await expect(commitDetails(page)).toHaveCount(0);
    await expect(code).toBeHidden();
    await octave.screenshot("commits-02-list");
    await commitSubjects(page).filter({ hasText: "Rename the shop" }).click();
    for (const text of ["Rename the shop", git(folder, "rev-parse", "--short", "HEAD~1").trim(), "Test · just now", "src/name.ts", "src/tax.ts", git(folder, "rev-parse", "--short", "HEAD~2").trim()]) await expect(commitDetails(page)).toContainText(text);
    for (const name of [/Push|Publish/, /^Fetch/, "Choose branch"]) await expect(page.getByRole("button", { name })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Hide remotes" })).toHaveCount(0);
    await octave.screenshot("commits-03-details");
    // The views of the changes are out of sight, so their key does nothing.
    await page.keyboard.press("d");
  });

  await test.step("a new commit arrives by itself, and the chosen one stays", async () => {
    commit(folder, { "src/tax.ts": "export const tax = 2;\n" }, "Raise the tax");
    await expect(commitSubjects(page)).toHaveText(["Raise the tax", /^Merge branch 'main'/, "Rename the shop", "Raise the price"]);
    await expect(reviewTab(page, "Commits")).toHaveText("Commits4");
    await expect(page.locator(".commit-row[data-selected]")).toContainText("Rename the shop");
  });

  await test.step("back on the changes, the file and the unfinished comment are still there", async () => {
    await reviewTab(page, "Commits").press("ArrowLeft");
    await expect(reviewTab(page, "Changes")).toBeFocused();
    await expect(page.locator(".file-heading")).toContainText("src/price.ts");
    await expect(button(page, "Unified")).toHaveAttribute("aria-pressed", "true");
    await expect(note).toHaveValue("Why two?");
    await reviewTab(page, "Commits").click();
    await expect(commitDetails(page)).toContainText("Rename the shop");
  });

  await test.step("everything stays in reach at the smallest width", async () => {
    await setReviewWidth(page, 510);
    await octave.screenshot("commits-04-mockup-width");
    for (const width of [360, 280]) {
      await setReviewWidth(page, width);
      for (const name of ["Changes", "Commits"] as const) {
        await reviewTab(page, name).click();
        await expect(reviewTab(page, name)).toBeInViewport({ ratio: 1 });
        expect(await page.locator(".review header").evaluate((header) => header.scrollWidth <= header.clientWidth && header.getBoundingClientRect().height <= 48)).toBe(true);
      }
      await expect(commitDetails(page)).toBeInViewport();
      expect(await page.locator(".commit-list").evaluate((list) => list.scrollWidth - list.clientWidth)).toBeLessThanOrEqual(0);
      await octave.screenshot(`commits-05-width-${width}`);
    }
  });

  await test.step("a turn chosen in the discussion shows its changes, and the next review starts there too", async () => {
    await setReviewWidth(page, 510);
    await page.locator(".turn-changes").first().click();
    await expect(reviewTab(page, "Changes")).toHaveAttribute("aria-selected", "true");
    await reviewTab(page, "Commits").click();
    await page.locator(".turn-changes").first().click();
    await expect(reviewTab(page, "Changes")).toHaveAttribute("aria-selected", "true");
    await reviewTab(page, "Commits").click();
    await button(page, "Close review").click();
    await expect(page.locator(".review")).toHaveCount(0);
    await openReview(octave);
    await expect(reviewTab(page, "Changes")).toHaveAttribute("aria-selected", "true");
  });

  const types = await octave.app.evaluate(() => (globalThis as any).askedTypes as string[]);
  expect(types).toContain("commits.implementation");
  expect(types.filter((type) => type === "commits.fetch" || type === "commits.list" || type === "commits.push")).toEqual([]);
  await octave.quit();
});

for (const method of ["merge", "squash"] as const) {
  test(`the tab with the commits says why it is empty, before the first one and after a ${method}`, async ({ lab, agents }) => {
    test.setTimeout(180_000);
    const root = createShop(lab);
    const octave = await open(lab, agents, root, method);
    await openQuickFix(octave, "Raise the price");
    await startImplementation(octave.page);
    const { folder } = await work(agents, "Raise the price", () => {});
    await expect(octave.reply.last()).toHaveText("Done.");
    const page = await openReview(octave);
    const tab = reviewTab(page, "Commits");
    const panel = page.getByRole("tabpanel", { name: "Commits" });

    await test.step("no commits, and commits that cannot be read", async () => {
      await tab.click();
      await expect(tab).toHaveText("Commits0");
      await expect(panel.getByRole("heading")).toHaveText("No commits yet");
      await octave.screenshot(`commits-06-none-${method}`);
      const gate = await holdAnswers(octave);
      await gate.set([], ["commits.implementation"]);
      commit(folder, { "src/price.ts": "export const price = 2;\n" }, "Raise the price");
      await expect(panel.getByRole("heading")).toHaveText("The commits cannot be read");
      await expect(tab).toHaveText("Commits");
      await octave.screenshot(`commits-07-unreadable-${method}`);
      await gate.set([]);
      await expect(commitSubjects(page)).toHaveText(["Raise the price"]);
      await expect(tab).toHaveText("Commits1");
    });

    await test.step("a conflict leaves them listed", async () => {
      await button(page, "Direct local merge").click();
      commit(root, { "src/price.ts": "export const price = 5;\n" }, "Another price");
      await expect(completion(page)).toContainText("1 file conflicts with main");
      await expect(commitSubjects(page)).toHaveText(["Raise the price"]);
      await expect(tab).toHaveText("Commits1");
      await octave.screenshot(`commits-08-conflict-${method}`);
      git(root, "reset", "--quiet", "--hard", "HEAD~1");
    });

    await test.step("after the merge it stays open and explains itself", async () => {
      if (method === "merge") await button(page, "Merge into main").click();
      else {
        await button(page, "Squash and merge into main").click();
        const writers = () => agents.claudes.filter(({ received }) => received[0]?.text.includes("<approved-scope>"));
        await expect.poll(() => writers().length).toBe(1);
        const [claude] = writers();
        const [request] = claude!.received;
        claude!.takes(request!);
        claude!.init();
        claude!.says('{"message":"feat: raise the price"}');
        claude!.result([request!], 100);
        claude!.idle();
        const confirm = button(squashDialog(page), "Squash into main");
        await expect(confirm).toBeEnabled();
        await confirm.click();
      }
      await expect(outcome(page)).toContainText("Merged into main");
      await expect(panel.getByRole("heading")).toHaveText("This work was merged");
      await expect(panel).toContainText("Its commits are listed here only until the merge. The project’s Git tab shows what was merged.");
      await expect(tab).toHaveText("Commits");
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(commitSubjects(page)).toHaveCount(0);
      await octave.screenshot(`commits-09-merged-${method}`);
      await reviewTab(page, "Changes").click();
      await expect(page.getByTestId("code")).toContainText("price = 2;");
    });
    await octave.quit();
  });
}
