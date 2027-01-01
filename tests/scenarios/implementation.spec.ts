import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { defaultDelivery, emptyBrief, type AgentSelection, type Implementation, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { instructions } from "../../packages/agent-acp/src/instructions.ts";
import { createRepository, fingerprint, git, write } from "../../packages/core/test/support/repository.ts";
import { expectClear, fadesOf } from "../support/fades.ts";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { openHandoff } from "../support/handoff.ts";
import { expectBannerAligned } from "../support/banner.ts";
import { paneSettled } from "../support/right-pane.ts";
import { choose, chooseModel, field } from "../support/select.ts";
import { drawn } from "../support/studio.ts";
import { StandInAgents, withoutNote } from "../support/stand-ins.ts";
import { expectNear } from "../support/near.ts";
import { checkCopy, copyReply } from "../support/copy-block.ts";
import { expectPrimary, expectWaiting } from "../support/button-colors.ts";
import { holdLaunches } from "../support/held-launches.ts";

/** Real repositories, real checkouts and the real adapters, above agents that the test plays. No model, network or credential. */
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

test("copy quote and individual commands in Implementation", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "copy", createApp(lab));
  await openQuickFix(octave, "Check the runner");
  await start(octave);
  const claude = await agents.claude("Check the runner");
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  claude.says(copyReply);
  claude.result([first], 100);
  await checkCopy(octave, "implementation");
});

const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const codexAgent: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const implementationOf = async (octave: Instance, title: string): Promise<Implementation> => (await workspace(octave)).implementations.find(({ scope }) => scope.title === title)!;
const button = ({ page }: { page: Page }, name: string) => page.getByRole("button", { name, exact: true });
const dialog = (octave: Instance, name: string) => octave.page.getByRole("dialog", { name });
const issue = (octave: Instance) => octave.page.getByRole("region", { name: "Implementation needs you" });
const hint = (octave: Instance) => octave.page.locator(".composer [role=status]");
/** The row of an implementation, with the status in it. */
const row = (octave: Instance, title: string) => octave.row("Octave", title);

import { openLegacyExperiment } from "../support/implementers.ts";

test("legacy experiment findings and reviewed delivery continue in the same checkout", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "experiment", createApp(lab));
  const { page } = octave;
  const capture = async (state: string) => {
    await page.screenshot({ path: `test-reports/screenshots/experiment-${state}.png`, animations: "disabled", scale: "css" });
  };
  const question = "Can the kite turn smoothly?";
  const pane = page.locator(".experiment-pane");
  await openLegacyExperiment(octave, claudeCode, { question, criteria: "Keep the fabric soft at small sizes." });
  const work = await implementationOf(octave, question);
  const claude = await agents.claude(work.scope.markdown);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  claude.startReply("The flexible frame keeps the edges soft.\n\nA rigid frame hides the wind.\n\n")("Check at icon size.");
  claude.result([first], 100);
  await button(octave, "Open latest findings").click();
  await expect(pane).toContainText("flexible frame");
  await capture("E1");
  await button(octave, "Share findings").click();
  const card = page.locator(".experiment-card");
  await expect.poll(async () => ({
    shared: (await workspace(octave)).implementations[0]?.scope,
    alert: await pane.locator("[role=alert]").allTextContents(),
    shown: await card.count(),
  }), { timeout: 4000 }).toEqual({ shown: 1, alert: [], shared: expect.objectContaining({ experiment: expect.objectContaining({ shares: [expect.anything()] }) }) });
  await expect(card).toContainText("rigid frame");
  await capture("D1");
  await card.getByText("Review delivery brief").click();
  await button(octave, "Define delivery requirements").click();
  await page.getByLabel("Delivery requirements and acceptance checks").fill("Use a flexible frame. Verify at icon size.");
  await button(octave, "Save revision").click();
  await expect(pane).toContainText("Revision 1");
  const stale = await page.evaluate(({ id, selection }) => (globalThis as unknown as Window).octave.implementations.experiment({
    action: "start", implementationId: id, revision: "0", entryId: null, text: "", selection,
  }), { id: work.id, selection: claudeCode });
  expect(stale.status).toBe("stale");
  await capture("A1");
  await pane.getByRole("button", { name: "Handoff…" }).click();
  await button(octave, "Start implementation").click();
  await expect(pane).toContainText("Experiment retained");
  await capture("I1");
  const duplicate = await page.evaluate(({ id, selection }) => (globalThis as unknown as Window).octave.implementations.experiment({
    action: "start", implementationId: id, revision: "1", entryId: null, text: "", selection,
  }), { id: work.id, selection: claudeCode });
  expect(duplicate.status).toBe("stale");
  const updated = (await workspace(octave)).implementations;
  expect(updated).toHaveLength(1);

  expect(updated[0]).toMatchObject({ id: work.id, discussionId: work.discussionId, scope: { experiment: { started: true, revision: 1 } } });
});

test("restores the selected implementation across reload and restart", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "restore-implementation", createApp(lab));
  await openQuickFix(octave, "Adjust the price");
  await start(octave);
  const selected = (instance: Instance) => expect(row(instance, "Adjust the price")).toHaveAttribute("aria-current", "true");
  await selected(octave);
  await octave.page.reload();
  await selected(octave);
  await octave.quit();
  const again = await lab.open("restore-implementation", { agents: agents.access });
  await selected(again);
  await again.page.screenshot({ path: "test-reports/screenshots/restored-implementation.png", animations: "disabled" });
});

/** What belongs to the person. Git keeps its records of the other checkouts below `.git`, so those are looked at one by one. */
function original(root: string) {
  const files = Object.fromEntries(Object.entries(fingerprint(root)).filter(([path]) => path !== ".git" && !path.startsWith(".git/")));
  return { files, status: git(root, "status", "--porcelain"), head: git(root, "rev-parse", "HEAD"), branch: git(root, "branch", "--show-current"), staged: git(root, "diff", "--cached"), stash: git(root, "stash", "list"), main: git(root, "rev-parse", "main") };
}

/** Committed files, and edits of the person that no agent may ever see. */
function createApp(lab: Lab, name = "shop") {
  const root = createRepository(join(lab.root, name), { "src/price.ts": "export const price = 1;\n", "src/legacy.ts": "export const legacy = true;\n", "README.md": "# Shop\n" });
  write(root, { "README.md": "# Shop, being rewritten\n", "notes.txt": "private\n", "src/staged.ts": "export {};\n" });
  git(root, "add", "src/staged.ts");
  return root;
}

/** The person picks this folder in the system dialog. */
const pick = (octave: Instance, path: string) =>
  octave.app.evaluate(({ dialog: system }, folder) => {
    system.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, path);

async function open(lab: Lab, agents: StandInAgents, profile: string, repository?: string) {
  const octave = await lab.open(profile, { agents: agents.access });
  if (await button(octave, "Stop").isVisible()) await button(octave, "Stop").click();
  if (repository) await pick(octave, repository);
  const saved = await octave.page.evaluate(async ([projectId, discussionId, agent, path]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(discussionId, agent);
    // Only a folder that the person has picked can become a repository.
    if (path) await bridge.review.chooseRepository();
    return path ? await bridge.review.saveRepositories(projectId, [path]) : null;
  }, [fixtureIds.octave, fixtureIds.diagnostics, claudeCode, repository ?? null] as const);
  if (repository) expect(saved).toEqual({ status: "accepted" });
  await expect.poll(async () => (await workspace(octave)).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status), { timeout: 15_000 }).toEqual(["available", "available"]);
  await octave.row("Octave", "Agent diagnostics").click();
  return octave;
}

/** From the menu of the discussion on screen. */
async function openQuickFix(octave: Instance, goal: string) {
  await button(octave, "Discussion menu").click();
  await button(octave, "Quick fix…").click();
  await dialog(octave, "Quick fix").getByRole("textbox", { name: "Goal" }).fill(goal);
  await expect(field(octave.page, "Start from")).toContainText("main · ");
}

async function saveProjectSetup(octave: Instance, setupCommand: string) {
  const project = (await workspace(octave)).projects.find(p => p.id === fixtureIds.octave)!;
  const result = await octave.page.evaluate(p => (globalThis as unknown as Window).octave.updateProject(p), { ...project, setupCommand });
  expect(result.status).toBe("accepted");
}

async function setUp(octave: Instance, command: string) {
  await button(octave, "Setup command optional").click();
  await octave.page.getByRole("textbox", { name: "Setup command" }).fill(command);
}

const start = (octave: Instance) => button(octave, "Start").click();

async function openReview(octave: Instance) {
  await button(octave, "Review").click();
  const { page } = octave;
  await page.locator(".review").first().waitFor();
  return page;
}
const tree = (page: Page) => page.getByRole("navigation", { name: "Changed files" });
const file = (page: Page, name: string) => tree(page).getByRole("button", { name: new RegExp(`^${name.replaceAll(".", "\\.")}`) });
const shot = async (page: Page, name: string) => {
  if (process.env["OCTAVE_SCREENSHOTS"]) await page.screenshot({ path: join(process.env["OCTAVE_SCREENSHOTS"], `${name}.png`), animations: "disabled" });
};

test("a comment on a streaming implementation reply steers the same run", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "streaming-comment", createApp(lab));
  await openQuickFix(octave, "Check the currency");
  await start(octave);
  const claude = await agents.claude((await workspace(octave)).implementations[0]!.scope.markdown);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  const finishReply = claude.startReply("Checking [prices].");
  const reply = octave.reply.last();
  await expect(reply).toHaveText("Checking [prices].");
  await reply.locator("p").click({ clickCount: 3 });
  const field = octave.page.getByRole("textbox", { name: "Comment", exact: true });
  await field.fill("Include tax?");
  await octave.screenshot("implementation-streaming");
  await field.press("ControlOrMeta+Enter");
  await expect(field).toBeHidden();
  await expect(button(octave, "Stop")).toBeVisible();
  finishReply("\n\n[prices]: https://example.com/prices");
  await expect(reply.getByRole("link")).toHaveText("prices");
  await octave.page.getByRole("button", { name: "Edit comment: Include tax?", exact: true }).click();
  await expect(octave.page.getByRole("dialog", { name: "Passage comment" }).locator("blockquote")).toHaveText("Checking [prices].");
  await octave.screenshot("implementation-quote");
  await field.press("Escape");
  await octave.message.press("ControlOrMeta+Enter");
  const steer = await claude.message(2);
  expect(withoutNote(steer.text)).toBe("> Checking [prices].\n\nInclude tax?");
  claude.folds(steer);
  claude.result([first, steer], 100);
  await expect(button(octave, "Stop")).toBeHidden();
  await octave.quit();
});

const goalField = (page: Page) => page.getByLabel("Implementation goal");
const startButton = (page: Page) => page.locator("dialog").getByRole("button", { name: "Start implementation" });

async function openNewImplementation(octave: Instance, goal: string) {
  await octave.page.evaluate((agent) => (globalThis as unknown as Window).octave.saveDefaultAgent(agent), claudeCode);
  // The last dialog can still be fading out.
  await expect(octave.page.locator("dialog")).toHaveCount(0);
  await octave.page.keyboard.press("ControlOrMeta+n");
  await octave.page.keyboard.press("ControlOrMeta+i");
  await expect(goalField(octave.page)).toBeFocused();
  await octave.page.keyboard.type(goal);
}

test("new discussion starts an implementation in one step, and its branch can change beside the goal", async ({ lab, agents }) => {
  const root = createApp(lab);
  git(root, "branch", "develop");
  const longName = "Luna extended context preview";
  agents.onAgent = (agent) => {
    if ("modelName" in agent) agent.modelName = longName;
  };
  const octave = await open(lab, agents, "discussion-launch", root);
  const { page } = octave;
  const branch = field(page, "Starting branch");

  await test.step("only the goal is missing, and one shortcut starts", async () => {
    await openNewImplementation(octave, "");
    await expect(branch).toHaveText("main");
    await expect(startButton(page)).toBeDisabled();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(goalField(page)).toBeFocused();
    await octave.screenshot("one-step-empty");
    await page.keyboard.type("Review the draft.");
    await expect(startButton(page)).toBeEnabled();
    await octave.screenshot("one-step-single");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(button(octave, "Goal")).toBeVisible();
    expect((await workspace(octave)).implementations).toMatchObject([{ baseRef: "refs/heads/main", targetRef: "refs/heads/main", setupCommand: null, scope: { markdown: "Review the draft." } }]);
  });

  await test.step("another branch also asks where the work goes, and the goal stays in reach", async () => {
    await openNewImplementation(octave, "Shorten");
    await expect(field(page, "Merge into")).toHaveCount(0);
    await branch.click();
    await expect(page.getByRole("option", { name: "main", exact: true })).toHaveAttribute("aria-selected", "true");
    await octave.screenshot("one-step-branch-open");
    await page.keyboard.press("Escape");
    await choose(page, "Starting branch", "develop");
    await expect(goalField(page)).toBeFocused();
    await expect(field(page, "Merge into")).toHaveText("develop");
    await choose(page, "Merge into", "main");
    await page.keyboard.type(" the draft.");
    await expect(goalField(page)).toHaveValue("Shorten the draft.");
    await octave.screenshot("one-step-branches");
    await startButton(page).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    expect((await workspace(octave)).implementations.at(-1)).toMatchObject({ baseRef: "refs/heads/develop", targetRef: "refs/heads/main" });
  });

  await test.step("a start waits for branches that are looked up again, and keeps the goal when one is gone", async () => {
    await openNewImplementation(octave, "Check the label");
    await choose(page, "Starting branch", "develop");
    await expect(startButton(page)).toBeEnabled();
    const { held, releaseLast, releaseAll } = await holdBranchLookups(octave);
    const focus = () => page.evaluate(() => (globalThis as any).dispatchEvent(new Event("focus")));
    git(root, "branch", "-m", "develop", "renamed");
    await focus();
    await expect.poll(held).toBe(1);
    await expect(startButton(page)).toBeDisabled();
    await page.keyboard.press("ControlOrMeta+Enter");
    await releaseLast();
    await expect(page.locator("dialog").getByRole("alert")).toHaveText("The local branch develop is no longer available. Choose where to start.");
    await expect(branch).toHaveText("Choose branch…");
    await expect(startButton(page)).toBeDisabled();
    await expect(goalField(page)).toHaveValue("Check the label");
    await octave.screenshot("one-step-branch-missing");
    await choose(page, "Starting branch", "renamed");
    await expect(startButton(page)).toBeEnabled();
    expect((await workspace(octave)).implementations).toHaveLength(2);
    await releaseAll();
  });

  await test.step("a thinking level and a long branch name still leave the footer on one line", async () => {
    git(root, "branch", "a-much-longer-name-for-a-branch");
    await page.evaluate(() => (globalThis as any).dispatchEvent(new Event("focus")));
    await chooseModel(page, "Model", longName);
    await choose(page, "Thinking level", { value: "low" });
    await choose(page, "Starting branch", "a-much-longer-name-for-a-branch");
    await expect(startButton(page)).toBeEnabled();
    await octave.screenshot("one-step-full-footer");
    const middle = async (target: Locator) => { const { y, height } = (await target.boundingBox())!; return y + height / 2; };
    expect(Math.abs(await middle(startButton(page)) - await middle(field(page, "Model")))).toBeLessThan(3);
    expect(Math.abs(await middle(branch) - await middle(field(page, "Model")))).toBeLessThan(3);
    expect(await field(page, "Thinking level").locator("span").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  });
});

test("new discussion shows the repository, setup command and permissions of a project with several repositories", async ({ lab, agents }) => {
  const { octave, page } = await openTwoRepositories(lab, agents);
  await page.evaluate((id) => (globalThis as unknown as Window).octave.setProjectPermissions(id, true), fixtureIds.octave);
  await openNewImplementation(octave, "Check the label");
  const repository = field(page, "Repository");
  const composer = page.locator("dialog");
  await expect(repository).toHaveText("Choose repository…");
  await expect(field(page, "Starting branch")).toHaveCount(0);
  await expect(startButton(page)).toBeDisabled();
  await octave.screenshot("one-step-choose-repository");
  await choose(page, "Repository", "meadow");
  await expect(goalField(page)).toBeFocused();
  await expect(field(page, "Starting branch")).toHaveText("main");
  await expect(field(page, "Merge into")).toHaveText("main");
  await expect(composer.getByText("Automatic permissions enabled.", { exact: true })).toBeVisible();
  await expect(startButton(page)).toBeEnabled();

  await test.step("the choice survives a look at the discussion, which shows nothing of it", async () => {
    await page.keyboard.press("ControlOrMeta+i");
    await expect(page.getByRole("button", { name: "Create discussion" })).toBeEnabled();
    for (const label of ["Repository", "Starting branch", "Merge into"]) await expect(field(page, label)).toHaveCount(0);
    await octave.screenshot("one-step-back-to-discussion");
    await page.keyboard.press("ControlOrMeta+i");
    await expect(repository).toHaveText("meadow");
    await expect(goalField(page)).toHaveValue("Check the label");
  });

  await test.step("a refused start says why beside the goal, and the next one uses the setup of the last", async () => {
    const { repositories } = await workspace(octave);
    const { id } = repositories.find(({ name }) => name === "meadow")!;
    await page.evaluate(async ([repositoryId, base, selection]) => {
      const { implementations } = (globalThis as unknown as Window).octave;
      await implementations.launch({ launchId: "launch-earlier", source: { type: "goal", goal: "Earlier work", discussionId: null }, repositoryId, baseRef: "refs/heads/main", base, selection, setupCommand: "echo ready" });
    }, [id, git(join(lab.root, "meadow"), "rev-parse", "main").trim(), claudeCode] as const);
    await page.evaluate(() => (globalThis as any).dispatchEvent(new Event("focus")));
    await expect(composer.getByText("Setup command · echo ready · Automatic permissions enabled.", { exact: true })).toBeVisible();
    await octave.screenshot("one-step-many");
    await octave.app.evaluate(({ ipcMain }) => {
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      ipcMain.removeHandler("octave:command");
      let isRefused = false;
      ipcMain.handle("octave:command", (event, input) => {
        if (input.type !== "implementation.launch" || isRefused) return original(event, input);
        isRefused = true;
        return { status: "rejected", reason: "storage-unavailable" };
      });
    });
    await startButton(page).click();
    await expect(composer.getByRole("alert")).toContainText("Octave cannot use its folder for checkouts.");
    await expect(goalField(page)).toHaveValue("Check the label");
    await octave.screenshot("one-step-refused");
    await goalField(page).press("ControlOrMeta+Enter");
    await expect(composer).toHaveCount(0);
    expect((await workspace(octave)).implementations.at(-1)).toMatchObject({ repositoryId: id, setupCommand: "echo ready", scope: { markdown: "Check the label" } });
  });

  await test.step("the repository used last is there at once", async () => {
    await openNewImplementation(octave, "Next");
    await expect(repository).toHaveText("meadow");
    await expect(startButton(page)).toBeEnabled();
  });

  await test.step("everything stays in reach in the smallest window and as if zoomed in", async () => {
    for (const [width, height] of [[760, 480], [507, 320]] as const) {
      await page.setViewportSize({ width, height });
      await octave.screenshot(`one-step-many-${width}`);
      await startButton(page).scrollIntoViewIfNeeded();
      await expect(startButton(page)).toBeInViewport({ ratio: 1 });
      expect(await composer.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    }
  });
});

test("new discussion adds a missing repository and asks for a missing model without leaving the goal", async ({ lab, agents }) => {
  const root = createApp(lab);
  const octave = await open(lab, agents, "discussion-no-repository");
  const { page } = octave;
  await pick(octave, root);
  await openNewImplementation(octave, "Check the label");
  await expect(startButton(page)).toBeDisabled();
  await octave.screenshot("one-step-no-repository");
  await button(octave, "Choose repository…").click();
  await expect(field(page, "Starting branch")).toHaveText("main");
  await expect(goalField(page)).toBeFocused();
  await expect(goalField(page)).toHaveValue("Check the label");
  await expect(startButton(page)).toBeEnabled();
  await page.evaluate(() => (globalThis as unknown as Window).octave.saveDefaultAgent(null));
  await expect(page.locator("dialog").getByRole("alert")).toHaveText("Choose a model to start.");
  await expect(startButton(page)).toBeDisabled();
  await octave.screenshot("one-step-no-model");
  await chooseModel(page, "Model", "Haiku 5.5");
  await expect(startButton(page)).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator("dialog")).toHaveCount(0);
  expect((await workspace(octave)).implementations).toHaveLength(1);
});

test("the transcript expands the system prompt for the current session", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "prompts", createApp(lab));
  const checkPrompt = async (expected: string) => {
    const thread = octave.page.getByTestId("thread");
    const summary = thread.getByText("System prompt", { exact: true });
    const prompt = thread.getByText(expected, { exact: true });
    await expect(summary).toBeVisible();
    await expect(prompt).toBeHidden();
    await summary.click();
    await expect(prompt).toBeVisible();
    await expect(summary).toBeInViewport();
    await summary.press("Enter");
    await expect(prompt).toBeHidden();
  };

  await checkPrompt(instructions.discussion);
  await openQuickFix(octave, "Show the currency");
  await start(octave);
  await expect(button(octave, "Goal")).toBeVisible();
  await checkPrompt(instructions.implementation);

  // The Studio does not see the files of a checkout, so it says how the page gets there.
  await octave.page.getByRole("group", { name: "Beside the discussion" }).getByRole("button", { name: "Design Studio" }).click();
  await button(octave, "Ask for a mockup").click();
  await expect(octave.message).toHaveValue(/^Mockup of \n\nReply with one complete HTML document/);
  await expect(octave.page.getByRole("complementary", { name: "Design Studio" }).getByRole("status")).toHaveText("The agent will reply with HTML. Paste it here to see it.");
  await octave.screenshot("implementation-studio-request");

  // The key that expands the Studio belongs to discussions.
  const pane = octave.page.getByRole("complementary", { name: "Design Studio" });
  const talk = pane.getByRole("button", { name: "Conversation", exact: true });
  await octave.message.press("ControlOrMeta+Shift+f");
  await expect(talk).toHaveCount(0);
  await octave.message.press("Escape");
  await expect(pane).toHaveCount(0);
  await octave.message.press("ControlOrMeta+Shift+f");
  await octave.page.waitForTimeout(300);
  await expect(pane).toHaveCount(0);
});

test("an approved brief becomes commits in a checkout of its own, and a review leads back to its agent", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const root = createApp(lab);
  const before = original(root);
  const octave = await open(lab, agents, "brief");
  await saveProjectSetup(octave, "echo \"in $(basename \"$PWD\")\"; echo generated > setup.log; echo setup.log >> \"$(git rev-parse --git-path info/exclude)\"");
  const { page } = octave;
  const title = "Agent diagnostics";

  await test.step("the approved brief starts it, and only what is missing is asked", async () => {
    await button(octave, "Discussion menu").click();
    await button(octave, "Decisions & brief history").click();
    await octave.page.getByRole("button", { name: "Edit brief" }).click();
    await page.getByRole("textbox", { name: "Goal" }).fill("Prices have a currency.");
    await page.getByRole("textbox", { name: "Acceptance checks" }).fill("The price is in euros");
    await button(octave, "Approve & implement").click();
    expect((await workspace(octave)).briefWork.revisions.at(-1)?.markdown).toContain("Prices have a currency.");
    expect((await workspace(octave)).implementations).toEqual([]);
    await expect(dialog(octave, "Implement now")).toContainText("Ready 1");
    await expect(button(octave, "Start")).toBeDisabled();
    await pick(octave, root);
    await button(octave, "Choose repository…").click();
    await expect(field(page, "Start from")).toContainText(`main · ${before.head.slice(0, 7)}`);
    await expect(dialog(octave, "Implement now")).toContainText("3 files in shop have changes that are not committed. They stay there");
    await expect(field(page, "Model")).toContainText("Haiku");
    const launch = dialog(octave, "Implement now");
    await octave.screenshot("B2-ready");
    await field(page, "Model").press("ArrowDown");
    await octave.screenshot("B2-model");
    await page.keyboard.press("Escape");
    await expect(field(page, "Model")).toBeFocused();
    await page.evaluate(async () => {
      const bridge = (globalThis as unknown as Window).octave;
      await bridge.pinModel({ backendId: "claude-code", modelId: "haiku" }, true);
      await bridge.pinModel({ backendId: "codex", modelId: "gpt-6-luna" }, true);
    });
    await page.keyboard.press("ControlOrMeta+Shift+m");
    await expect(launch.locator(".pinned-strip")).toBeVisible();
    await expect(field(page, "Model")).toContainText("Luna");
    await page.keyboard.press("ControlOrMeta+Shift+m");
    await expect(field(page, "Model")).toContainText("Haiku");
    const labels = launch.locator(".select > span, .launch-base p[title]");
    const originals = await labels.evaluateAll(nodes => nodes.map(node => node.firstChild!.textContent!));
    await labels.evaluateAll(nodes => nodes.forEach(node => node.firstChild!.textContent = "long-branch-or-subject".repeat(12)));
    for (const width of [468, 360]) {
      await launch.evaluate((el, width) => { el.style.width = width + "px"; el.style.maxHeight = "330px"; }, width);
      expect(await launch.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await button(octave, "Start").scrollIntoViewIfNeeded();
      await expect(button(octave, "Start")).toBeInViewport();
      expect(await launch.locator(".select").evaluateAll(nodes => nodes.every(node => {
        const dialog = node.closest("dialog")!.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        const arrow = node.querySelector("svg")!.getBoundingClientRect();
        return box.left >= dialog.left && box.right <= dialog.right && arrow.right <= box.right;
      }))).toBe(true);
    }
    await labels.evaluateAll((nodes, values) => nodes.forEach((node, index) => node.firstChild!.textContent = values[index]!), originals);
    await launch.evaluate(el => { el.style.width = ""; el.style.maxHeight = ""; el.scrollTop = 0; });
    await expect(page.locator("#launch-setup")).toHaveCount(0);
    await octave.screenshot("02-implement-now");
    // From the setup command, and the second press finds it on its way.
    for (let press = 0; press < 2; press += 1) await page.keyboard.press("ControlOrMeta+Enter");
  });

  const text = `Implement the approved brief “${title}” (Ready 1).`;
  const claude = await agents.claude(text);
  const first = await claude.message(1);
  const implementation = await implementationOf(octave, title);
  const checkout = claude.folder;
  const branch = implementation.branch!;

  await test.step("the agent gets the whole brief, in the checkout, after the setup", async () => {
    expect(checkout).not.toContain(root);
    expect(git(checkout, "branch", "--show-current").trim()).toBe(branch);
    expect(first.text).toContain("Prices have a currency.");
    expect(first.text).toContain("- [ ] The price is in euros");
    expect(claude.mode).toBe("acceptEdits");
    expect(existsSync(join(checkout, "setup.log"))).toBe(true);
    expect(existsSync(join(checkout, "notes.txt"))).toBe(false);
    expect(readFileSync(join(checkout, "README.md"), "utf8")).toBe("# Shop\n");
    await expect(octave.page.getByRole("region", { name: "Implementation", exact: true })).toContainText(`octave/`);
    const working = page.locator('.sessions [data-status="Working"]');
    await expect(working).toContainText("Working");
    await expect(working.getByRole("img", { name: "Claude Code" })).toBeVisible();
    await expect(working.locator("svg")).toBeVisible();
  });

  await test.step("the brainstorm stays anchored as its sessions fold and unfold", async () => {
    const toggle = button(octave, "Implementation sessions");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const parent = page.locator(".session-parent .discussion");
    await expect(parent).toContainText(title);
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      for (const expanding of [false, true]) {
        const place = (await toggle.boundingBox())!.y;
        await toggle.click();
        if (expanding) await expect(page.locator(".sessions .discussion")).toBeInViewport({ ratio: 1 });
        else await expect.poll(() => toggle.evaluate((control) => control.parentElement!.nextElementSibling!.getBoundingClientRect().height)).toBeLessThan(2);
        expectNear((await toggle.boundingBox())!.y, place);
        await expect(parent.locator("small")).toHaveAttribute("aria-hidden", String(expanding));
        await expect(parent).toHaveAttribute("aria-current", String(!expanding));
        if (!expanding) await expect(parent).toContainText("Working");
      }
    }
    const child = page.locator(".sessions .discussion");
    await parent.press("ArrowLeft");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await parent.press("ArrowRight");
    await expect(child).toBeFocused();
    await child.press("ArrowLeft");
    await expect(parent).toBeFocused();
    await parent.press("ArrowDown");
    await expect(child).toBeFocused();
    await child.press("ArrowUp");
    await expect(parent).toBeFocused();
    const divider = page.getByRole("separator", { name: "Resize sidebar" });
    for (let i = 0; i < 3; i++) await divider.press("ArrowLeft");
    await expect(divider).toHaveAttribute("aria-valuenow", "200");
    const status = (await child.locator("small").boundingBox())!;
    const bounds = (await parent.boundingBox())!;
    expect(status.x + status.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    for (let i = 0; i < 3; i++) await divider.press("ArrowRight");
    await page.emulateMedia({ reducedMotion: "no-preference" });
  });

  await test.step("the review keeps the comparison and disabled merge together while working", async () => {
    write(checkout, { "src/price.ts": "export const price = 1;\nexport const currency = \"EUR\";\n", "src/currency.ts": "export type Currency = \"EUR\";\n" });
    git(root, "branch", "develop");
    // The button of a merge that keeps all commits folds its label.
    await page.evaluate(async (delivery) => {
      const { octave: bridge } = globalThis as unknown as { octave: OctaveBridge };
      await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, delivery);
    }, { ...defaultDelivery, method: "merge" as const });
    await openReview(octave);
    await page.mouse.move(0, 0);
    const pane = page.locator(".review-pane");
    const agent = pane.getByRole("button", { name: "Agent working" });
    const merge = pane.getByRole("button", { name: "Merge into main" });
    const source = pane.getByRole("button", { name: branch });
    await expect(agent).toBeVisible();
    await expect(merge).toBeDisabled();
    await pane.evaluate((element) => { element.style.width = "493px"; });
    await expect(merge.locator("span")).toBeHidden();
    await expect(pane.locator(".progress")).toContainText("0/2 viewed");
    const controls = [source, field(pane, "Destination"), agent, merge];
    const boxes = await Promise.all(controls.map(async (control) => (await control.boundingBox())!));
    for (const [index, box] of boxes.entries()) {
      expectNear(box.y + box.height / 2, boxes[0]!.y + boxes[0]!.height / 2);
      if (index > 0) expect(box.x).toBeGreaterThan(boxes[index - 1]!.x + boxes[index - 1]!.width);
    }
    expect(await source.locator("code").evaluate((code) => code.scrollWidth > code.clientWidth)).toBe(true);
    await shot(page, "review-working");
    await agent.hover();
    await expect(pane.getByRole("tooltip")).toContainText("before merging");
    await page.mouse.move(0, 0);
    await agent.focus();
    await expect(pane.getByRole("tooltip")).toContainText("before merging");
    await shot(page, "review-reason");
    await source.hover();
    await expect(pane.getByRole("tooltip").filter({ hasText: branch })).toBeVisible();
    await page.mouse.move(0, 0);
    await source.focus();
    await expect(pane.getByRole("tooltip").filter({ hasText: branch })).toBeVisible();
    await shot(page, "review-branch");
    await pane.getByRole("combobox", { name: "Destination" }).click();
    await shot(page, "review-destination");
    await page.getByRole("option", { name: "develop", exact: true }).click();
    await expect(pane.getByRole("button", { name: "Merge into develop" })).toBeDisabled();
    await choose(page, "Destination", "main");
    await expect(merge).toBeDisabled();
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      for (const width of [600, 540]) {
        await pane.evaluate((element, size) => { element.style.width = size + "px"; }, width);
        await expect.poll(() => merge.evaluate((control) => control.querySelector("span")!.offsetWidth > 0)).toBe(width === 600);
        await expect(merge).toBeInViewport({ ratio: 1 });
        if (width === 600) await shot(page, "review-wide");
      }
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await button(octave, "Close review").click();
  });

  await test.step("it commits, with a permission for the command", async () => {
    claude.takes(first);
    claude.init();
    claude.says("I add the currency.");
    const commit = { name: "Bash", input: { command: "git commit -am 'Add the currency'" } };
    claude.usesTool("commit", commit);
    const asked = claude.asks("commit", commit);
    await expect(octave.permission).toContainText("git commit");
    await expect(page.locator(".sessions .discussion")).toContainText("Question");
    const toggle = button(octave, "Implementation sessions");
    await toggle.click();
    await expect(page.locator(".session-parent .discussion")).toContainText("Question");
    await toggle.click();
    await octave.screenshot("03-permission");
    const timer = page.locator("article[data-run]").last().locator(".run-duration");
    await expect(timer).toBeVisible();
    const waiting = await timer.innerText();
    await expect(timer).not.toHaveText(waiting);
    await page.screenshot({ path: "test-reports/screenshots/duration-waiting.png" });
    await octave.permission.getByRole("button", { name: "Allow once" }).click();
    expect(await asked).toMatchObject({ behavior: "allow" });
    git(checkout, "add", "--all");
    git(checkout, "commit", "--quiet", "--message", "Add the currency");
    claude.toolEnds("commit");
    claude.says("Prices have a currency now, and it is committed.");
    claude.result([first], 900);
    claude.idle();
    await expect(octave.reply.last()).toContainText("it is committed");
    await expect(page.locator(".sessions .discussion")).toContainText("Open");
    await toggle.click();
    await expect(page.locator(".session-parent .discussion")).toContainText("Open");
    await toggle.click();
    await octave.screenshot("04-finished");
  });

  const review = await openReview(octave);
  await test.step("a clean working tree still shows what was committed", async () => {
    expect(git(checkout, "status", "--porcelain")).toBe("");
    await expect(review.locator(".head")).toHaveText(`${branch} HEAD · ${git(checkout, "rev-parse", "HEAD").slice(0, 7)} · since main ${before.head.slice(0, 7)}`);
    await expect(file(review, "price.ts")).toBeVisible();
    await expect(file(review, "currency.ts")).toBeVisible();
    await expect(tree(review).getByRole("button", { name: /README|notes|staged/ })).toHaveCount(0);
    await shot(review, "05-review-of-commits");
  });

  await test.step("edits by hand on top of the commit join it: staged, unstaged and untracked", async () => {
    write(checkout, { "src/legacy.ts": "export const legacy = false;\n", "src/by-hand.ts": "export const byHand = true;\n", "src/price.ts": "export const price = 2;\nexport const currency = \"EUR\";\n" });
    git(checkout, "add", "src/legacy.ts");
    for (const name of ["legacy.ts", "by-hand.ts", "price.ts", "currency.ts"]) await expect(file(review, name)).toBeVisible();
    await file(review, "legacy.ts").click();
    await file(review, "price.ts").click();
    await expect(review.getByText("export const price = 2;")).toBeVisible();
    await shot(review, "06-commits-and-edits");
  });

  await test.step("a comment goes to the draft of the implementation, with both revisions", async () => {
    const line = (await review.getByText("export const price = 2;", { exact: true }).boundingBox())!;
    await review.mouse.move(line.x + 12, line.y + line.height / 2);
    await review.mouse.down();
    await review.mouse.move(line.x + 40, line.y + line.height / 2, { steps: 4 });
    await review.mouse.up();
    const note = review.getByRole("textbox", { name: "Comment", exact: true });
    await note.fill("Keep the old price.");
    await shot(review, "07-comment");
    await note.press("ControlOrMeta+Enter");
    await expect(review.getByText(/Added to the draft/)).toBeVisible();
    await review.getByRole("button", { name: "Close review" }).click();
    await expect(octave.page.getByRole("button", { name: "Open comment on price.ts, line 1: Keep the old price." })).toBeVisible();
    await octave.row("Octave", "Agent diagnostics").first().click();
    await octave.page.getByRole("button", { name: /^Implementation Agent diagnostics/ }).last().click();
    await octave.message.fill("One thing.");
    await octave.message.press("ControlOrMeta+Enter");
    const next = await agents.claude("One thing.");
    const message = await next.message(1);
    expect(next.folder).toBe(checkout);
    expect(next.resumed).toBe(claude.sessionId);
    expect(message.text).toContain("Keep the old price.");
    expect(message.text).toContain(`base ${before.head.slice(0, 10)}`);
    expect(message.text).toContain(git(checkout, "rev-parse", "HEAD").slice(0, 10));
    next.takes(message);
    next.init();
    next.says("The old price is back.");
    next.result([message], 200);
    next.idle();
    await expect(octave.reply.last()).toHaveText("The old price is back.");
  });

  await test.step("the approved brief stays in reach, and so does the plan", async () => {
    await button(octave, "Brief").click();
    await expect(page.getByRole("complementary", { name: "Approved brief" })).toContainText("Prices have a currency.");
    await octave.screenshot("08-approved-brief");
    await page.keyboard.press("Escape");
    await octave.page.getByRole("region", { name: "Implementation", exact: true }).getByRole("button", { name: "Open" }).click();
    await button(octave, "Discussion menu").click();
    await button(octave, "Decisions & brief history").click();
    await button(octave, "Ready").click();
    await expect(page.getByRole("region", { name: "Started from this brief" })).toContainText("Claude Code · Haiku 5.5 · shop");
    await page.keyboard.press("Escape");
  });

  expect(original(root)).toEqual(before);
  await octave.quit();
  expect(original(root)).toEqual(before);
});

test("long session names leave room for sidebar states and actions", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "long-names", createApp(lab));
  const { page } = octave;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openQuickFix(octave, "Add a currency");
  await button(octave, "Start").click();
  const child = page.locator(".sessions .session-row");
  await expect(child).toContainText("Working");
  const childId = (await workspace(octave)).implementations[0]!.discussionId;
  const divider = page.getByRole("separator", { name: "Resize sidebar" });
  for (let i = 0; i < 3; i++) await divider.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "200");

  const projects = page.locator(".projects");
  const toggle = button(octave, "Implementation sessions");
  const project = button(octave, "Toggle Octave");
  const screenshots = process.env["OCTAVE_SCREENSHOTS"];
  async function fits() {
    expect(await projects.evaluate(list => list.scrollWidth - list.clientWidth)).toBe(0);
    for (const status of await projects.locator('small[data-status]:not([aria-hidden="true"], [inert] *):visible').all()) {
      await expect(status).toBeInViewport({ ratio: 1 });
      expect(await status.evaluate(label => label.scrollWidth <= label.clientWidth)).toBe(true);
    }
  }

  for (const [mode, title] of [["hover", "Show each price in the currency selected by the visitor"], ["focus", "Currency".repeat(12)]] as const) {
    await page.evaluate(async ([parent, child, title]) => {
      const { octave } = globalThis as unknown as Window;
      await octave.renameDiscussion(parent, title);
      await octave.renameDiscussion(child, title);
      await octave.saveSessionNote(parent, "Remember this about the session. ".repeat(4));
      await octave.saveSessionNote(child, "Remember".repeat(20));
    }, [fixtureIds.diagnostics, childId, title] as const);
    await expect(child.locator(".title")).toHaveText(title);
    await expect(child.locator(".note-preview")).toBeInViewport({ ratio: 1 });
    const [toggleBox, titleBox] = [await toggle.boundingBox(), await page.locator(".session-parent .discussion").boundingBox()];
    expectNear(toggleBox!.y + toggleBox!.height / 2, titleBox!.y + titleBox!.height / 2);
    await fits();
    if (mode === "hover") await child.hover();
    else {
      await page.mouse.move(500, 300);
      await page.locator(".session-parent .session-more").press("Tab");
      await expect(page.locator(".session-parent .note-preview")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(child.locator(".discussion")).toBeFocused();
      // Even in the narrowest sidebar, the name of the agent leaves the title readable.
      const agent = child.locator(".agent-name");
      await expect(agent).toBeInViewport({ ratio: 1 });
      const name = (await child.locator(".title").boundingBox())!;
      expect((await agent.boundingBox())!.y).toBeGreaterThanOrEqual(name.y + name.height);
    }
    // Long names once pushed the status and the menu out of the sidebar (a03e653e).
    await expect(child.locator(".session-more")).toHaveCSS("opacity", "1");
    await expect(child.locator(".session-more")).toBeInViewport({ ratio: 1 });
    await expect(child.locator(".title")).toHaveCSS("text-overflow", "ellipsis");
    expect(await child.locator(".title").evaluate(name => name.scrollWidth > name.clientWidth)).toBe(true);
    await fits();
    if (screenshots) await page.locator(".sidebar").screenshot({ path: join(screenshots, mode + ".png") });
    await toggle.click();
    await fits();
    if (screenshots && mode === "focus") await page.locator(".sidebar").screenshot({ path: join(screenshots, "folded.png") });
    await project.click();
    await fits();
    await project.click();
    await toggle.click();
  }

  await page.addStyleTag({ content: ".projects { max-height: 100px }" });
  await projects.locator(".discussion").last().scrollIntoViewIfNeeded();
  expect(await projects.evaluate(list => list.scrollTop)).toBeGreaterThan(0);
  await expect(projects.locator(".discussion").last()).toBeInViewport({ ratio: 1 });
});

test("two agents implement in one repository at the same time, and a double click starts one", async ({ lab, agents }) => {
  const root = createApp(lab);
  const before = original(root);
  const octave = await open(lab, agents, "two", root);
  const planning = octave.page.locator(".discussion-list > li").filter({ hasText: "Agent diagnostics" }).locator("> .session-row");
  const titleLeft = (await planning.locator(".title").boundingBox())!.x;
  await expect(planning.locator(".discussion-marker")).toBeVisible();

  await openQuickFix(octave, "Add a currency");
  await dialog(octave, "Quick fix").locator('input[type="file"]').setInputFiles({ name: "example.txt", mimeType: "text/plain", buffer: Buffer.from("EUR") });
  await expect(button(octave, "Remove example.txt")).toBeVisible();
  await octave.screenshot("09-quick-fix");
  await button(octave, "Start").dblclick();
  await expect.poll(async () => (await workspace(octave)).implementations.length).toBe(1);
  const goal = (await workspace(octave)).implementations[0]!.scope.markdown;
  const claude = await agents.claude(goal);
  const one = await claude.message(1);
  expect((await workspace(octave)).implementations).toHaveLength(1);
  await expect(planning.locator(".session-toggle")).toBeVisible();
  await expect(planning.locator(".discussion-marker")).toHaveCount(0);
  expectNear((await planning.locator(".title").boundingBox())!.x, titleLeft);
  await test.step("the goal names its file, and no path", async () => {
    await button(octave, "Read").click();
    const scope = octave.page.getByRole("complementary", { name: "Goal" });
    await expect(scope.locator(".attachment-file")).toHaveText("example.txt");
    await expect(scope.locator(".goal-text")).toHaveText("Add a currency");
    await expect(scope).not.toContainText(".octave");
    await octave.screenshot("goal-with-file");
    await scope.getByRole("button", { name: "Close goal" }).click();
    await expect(scope).toHaveCount(0);
  });

  const toggle = button(octave, "Implementation sessions");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await test.step("the same command again names the same one, and a changed one is refused", async () => {
    const answers = await octave.page.evaluate(async ([repositoryId, base_, selection, planningId]) => {
      const { octave: bridge } = globalThis as unknown as Window;
      const request = { launchId: "launch-again", source: { type: "goal", goal: "Remove what is old", discussionId: planningId }, repositoryId, baseRef: "refs/heads/main", base: base_, selection, setupCommand: null } as const;
      const results = await Promise.all([bridge.implementations.launch(request), bridge.implementations.launch(request)]);
      return [...results, await bridge.implementations.launch({ ...request, setupCommand: "true" })];
    }, [(await workspace(octave)).repositories[0]!.id, before.head.trim(), codexAgent, fixtureIds.diagnostics] as const);
    expect(answers[1]).toEqual({ ...answers[0], duplicate: true });
    expect(answers[2]).toEqual({ status: "rejected", reason: "launch-conflict" });
    expect((await workspace(octave)).implementations).toHaveLength(2);
  });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const group = octave.page.locator(".sessions .title");
  await expect(group).toHaveText(["Add a currency", "Remove what is old"]);
  await test.step("selected and unselected sessions follow the connector and indent their titles", async () => {
    // The line to a session once ran through its icon (5b8d28c9).
    const parent = (await octave.page.locator(".session-parent .title").boundingBox())!;
    for (const current of [true, false]) {
      const session = octave.page.locator(`.sessions .discussion[aria-current="${current}"]`);
      const connector = await session.evaluate((button) => {
        const curve = button.ownerDocument.defaultView!.getComputedStyle(button, "::before");
        return {
          content: curve.content,
          stroke: curve.borderBottomWidth,
          right: button.getBoundingClientRect().left + parseFloat(curve.left) + parseFloat(curve.width) + parseFloat(curve.borderLeftWidth),
        };
      });
      expect(connector.content).not.toBe("none");
      expect(connector.stroke).not.toBe("0px");
      const diamond = (await session.locator(":scope > svg").boundingBox())!;
      const title = (await session.locator(".title").boundingBox())!;
      expect(diamond.x).toBeGreaterThan(connector.right);
      expect(title.x).toBeGreaterThan(diamond.x + diamond.width);
      expect(title.x).toBeGreaterThan(parent.x);
    }
  });
  await row(octave, "Agent diagnostics").press("Alt+ArrowDown");
  await expect(octave.page.locator(".discussion-list > li:last-child .sessions .title")).toHaveCount(2);
  const codex = await agents.codex("Remove what is old");
  const two = await codex.started(1);
  const folder = codex.thread["cwd"] as string;

  const relative = JSON.parse(goal.split("Attachment: ")[1]!) as string;
  expect(readFileSync(join(claude.folder, relative), "utf8")).toBe("EUR");
  expect(git(claude.folder, "status", "--porcelain")).toBe("");
  expect(existsSync(join(folder, relative))).toBe(false);
  expect(folder).not.toBe(claude.folder);
  expect(git(folder, "branch", "--show-current")).not.toBe(git(claude.folder, "branch", "--show-current"));
  expect(JSON.stringify([codex.thread, codex.turn])).toMatch(/workspace-?[wW]rite/);
  claude.takes(one);
  claude.init();
  codex.records(two);
  write(claude.folder, { "src/price.ts": "export const price = 1; // EUR\n" });
  write(folder, { "src/legacy.ts": "export const legacy = false;\n" });
  git(claude.folder, "commit", "--quiet", "--all", "--message", "One");
  git(folder, "commit", "--quiet", "--all", "--message", "Two");
  claude.says("One is done.");
  codex.says(two.turnId, "Two is done.");
  await expect(row(octave, "Add a currency")).toContainText("Working");
  await expect(row(octave, "Remove what is old")).toContainText("Working");
  await octave.screenshot("10-two-at-once");
  await test.step("each running session shows the logo of its agent, and names it on hover and focus", async () => {
    const { page } = octave;
    const sidebar = (name: string) => page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/sidebar-agents-${name}.png`, animations: "disabled" });
    await page.mouse.move(500, 300);
    await sidebar("both");
    const sources = new Set<string | null>();
    for (const [title, agent] of [["Add a currency", "Claude Code"], ["Remove what is old", "Codex"]] as const) {
      const session = page.locator(".sessions").getByRole("button", { name: `Implementation ${title} Working ${agent}`, exact: true });
      const logo = session.getByRole("img", { name: agent, exact: true });
      const name = session.locator(".agent-name");
      await expect(session.locator('[data-status="Working"] > svg')).toBeVisible();
      await expect(logo).toHaveJSProperty("complete", true);
      await expect(logo).not.toHaveJSProperty("naturalWidth", 0);
      sources.add(await logo.getAttribute("src"));
      await expect(name).toBeHidden();
      const resting = (await logo.boundingBox())!;
      await page.mouse.move(resting.x + resting.width / 2, resting.y + resting.height / 2);
      expectNear(await logo.boundingBox(), resting);
      await expect(name).toHaveText(agent);
      await expect(name).toBeInViewport({ ratio: 1 });
      await sidebar(`hover-${agent === "Codex" ? "codex" : "claude"}`);
      await page.mouse.move(500, 300);
      await expect(name).toBeHidden();
      await row(octave, "Agent diagnostics").focus();
      for (let i = 0; i < 3 && !await session.evaluate(node => node === node.ownerDocument.activeElement); i++) await page.keyboard.press("ArrowDown");
      await expect(session).toBeFocused();
      await expect(name).toBeInViewport({ ratio: 1 });
      await sidebar(`focus-${agent === "Codex" ? "codex" : "claude"}`);
    }
    expect(sources.size).toBe(2);
    await expect(page.locator('.quota-provider[data-provider="claude-code"] img')).toHaveAttribute("src", [...sources][0]!);
    // One logo would hide the other agent, so the folded group keeps only the loader.
    await toggle.click();
    const folded = page.locator('.session-parent [data-status="Working"]');
    await expect(folded.locator("svg")).toBeVisible();
    await expect(folded).toHaveText("Working");
    await expect(folded.getByRole("img")).toHaveCount(0);
    await page.mouse.move(500, 300);
    await sidebar("folded");
    await toggle.click();
  });

  for (const [title, changed, other] of [["Add a currency", "price.ts", "legacy.ts"], ["Remove what is old", "legacy.ts", "price.ts"]] as const) {
    await row(octave, title).click();
    const review = await openReview(octave);
    await expect(file(review, changed)).toBeVisible();
    await expect(file(review, other)).toHaveCount(0);
    await review.getByRole("button", { name: "Close review" }).click();
  }
  claude.says("Ready for review.");
  claude.result([one], 100);
  claude.idle();
  const currency = row(octave, "Add a currency");
  await expect(currency).toContainText("New");
  await octave.screenshot("sidebar-new");
  await toggle.click();
  const parent = row(octave, "Agent diagnostics");
  await expect(parent).toContainText("New");
  await octave.screenshot("sidebar-collapsed");
  await parent.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(currency).toContainText("New");
  await currency.click();
  await expect(currency).toContainText("Open");
  await row(octave, "Remove what is old").click();
  const { page } = octave;
  const actions = page.locator(".session-parent .session-more");
  const close = page.locator(".session-row :popover-open button", { hasText: "Close" });
  const confirmation = dialog(octave, "Close discussion");
  await row(octave, "Agent diagnostics").hover();
  await expect(actions).toHaveCSS("opacity", "1");
  const icon = actions.locator("svg");
  expect(await icon.innerHTML()).toBe(await button(octave, "Octave menu").locator("svg").innerHTML());
  await expect(icon).toBeInViewport({ ratio: 1 });
  await octave.screenshot("close-hover");
  await actions.click();
  await expect(close).toHaveText("Close C");
  await octave.screenshot("close-menu");
  await close.click();
  const running = confirmation.getByRole("checkbox", { name: /Remove what is old/ });
  await expect(running).toBeDisabled();
  await expect(running).not.toBeChecked();
  await octave.screenshot("close-running");
  await confirmation.getByText("Cancel").click();
  await test.step("bulk close skips running work and leaves unselected implementations open", async () => {
    await parent.click({ modifiers: ["ControlOrMeta"] });
    await page.locator(".close-selected").click();
    const bulk = dialog(octave, "Close selected sessions");
    await expect(bulk).toContainText("1 running child session will stay open.");
    await bulk.getByRole("checkbox", { name: "Include 1 child session" }).uncheck();
    await bulk.getByRole("button", { name: "Close 1 session" }).click();
    await expect(parent).toHaveCount(0);
    await expect(currency).toBeVisible();
    await expect(page.locator(".close-notice")).toContainText("Still running and left open: Remove what is old");
    await octave.screenshot("bulk-running");
    await page.keyboard.press("Escape");
    await page.evaluate(id => (globalThis as unknown as Window).octave.reopenDiscussion(id), fixtureIds.diagnostics);
    await expect(parent).toBeVisible();
  });
  codex.uses(two.turnId, 100);
  codex.completes(two.turnId);
  await expect(row(octave, "Remove what is old")).not.toContainText("Working");
  await actions.click();
  await close.click();
  await expect(confirmation.locator(":checked")).toHaveCount(2);
  await octave.screenshot("close-all");
  await running.uncheck();
  await octave.screenshot("close-selected");
  await confirmation.getByText("Close 2 sessions").click();
  await expect(row(octave, "Agent diagnostics")).toHaveCount(0);
  await expect(row(octave, "Add a currency")).toHaveCount(0);
  await expect(row(octave, "Remove what is old")).toBeVisible();
  await expect(confirmation).toHaveCount(0);
  await octave.screenshot("close-result");

  await test.step("child and childless parent close individually", async () => {
    await page.evaluate(id => (globalThis as unknown as Window).octave.reopenDiscussion(id), fixtureIds.diagnostics);
    const childActions = page.locator(".sessions .session-more");
    await childActions.press("Enter");
    await expect(page.locator(".session-row :popover-open button").first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await close.press("Enter");
    await expect(row(octave, "Remove what is old")).toHaveCount(0);
    await expect(confirmation).toHaveCount(0);
    await row(octave, "Agent diagnostics").locator("..").locator(".session-more").click();
    await close.click();
    await expect(row(octave, "Agent diagnostics")).toHaveCount(0);
    await expect(confirmation).toHaveCount(0);
  });
  expect(original(root)).toEqual(before);
  await octave.quit();
});

test("a renamed explicit start branch requires a new choice", async ({ lab, agents }) => {
  const root = createApp(lab);
  git(root, "branch", "release");
  const octave = await open(lab, agents, "renamed-start", root);
  const { page } = octave;
  await openQuickFix(octave, "Check the label");
  await choose(page, "Start from", { value: "refs/heads/release" });
  await expect(field(page, "Merge into")).toHaveText("release");
  git(root, "branch", "-m", "release", "renamed");
  await page.evaluate(() => (globalThis as any).dispatchEvent(new Event("focus")));
  await expect(field(page, "Start from")).not.toContainText("release");
  await expect(button(octave, "Start")).toBeDisabled();
  await expect(dialog(octave, "Quick fix").getByRole("alert")).toContainText("release");
  await expect(field(page, "Merge into")).toHaveText("Choose…");
  await choose(page, "Start from", { value: "refs/heads/renamed" });
  await expect(field(page, "Merge into")).toHaveText("renamed");
  await expect(button(octave, "Start")).toBeEnabled();
  await octave.quit();
});

async function openTwoRepositories(lab: Lab, agents: StandInAgents) {
  const first = createApp(lab, "orchard");
  const second = createApp(lab, "meadow");
  const octave = await open(lab, agents, "setup-choice", first);
  const { page } = octave;
  await pick(octave, second);
  const saved = await page.evaluate(async ([projectId, paths]) => {
    const { review } = (globalThis as unknown as Window).octave;
    await review.chooseRepository();
    return review.saveRepositories(projectId, [...paths]);
  }, [fixtureIds.octave, [first, second]] as const);
  expect(saved).toEqual({ status: "accepted" });
  return { octave, page, first };
}

async function twoRepositories(lab: Lab, agents: StandInAgents) {
  const opened = await openTwoRepositories(lab, agents);
  await button(opened.octave, "Discussion menu").click();
  await button(opened.octave, "Quick fix…").click();
  await choose(opened.page, "Repository", "orchard");
  return opened;
}

async function holdBranchLookups(octave: Instance) {
  await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const shared = globalThis as unknown as { held: Array<() => void> };
    shared.held = [];
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      if (input.type === "implementation.look") await new Promise<void>((resume) => shared.held.push(resume));
      return original(event, input);
    });
  });
  const held = () => octave.app.evaluate(() => (globalThis as any).held.length);
  const releaseLast = () => octave.app.evaluate(() => (globalThis as any).held.pop()());
  /** Later lookups are answered at once again. */
  const releaseAll = () => octave.app.evaluate(() => {
    const shared = globalThis as unknown as { held: { push(resume: () => void): void } };
    shared.held = { push: (resume) => resume() };
  });
  return { held, releaseLast, releaseAll };
}

test("refocusing Quick fix prevents launch until the current branch list arrives", async ({ lab, agents }) => {
  const root = createApp(lab);
  git(root, "branch", "release");
  const octave = await open(lab, agents, "focus-refresh", root);
  const { page } = octave;
  await openQuickFix(octave, "Check the label");
  await choose(page, "Start from", { value: "refs/heads/release" });
  await expect(button(octave, "Start")).toBeEnabled();
  const { held, releaseLast } = await holdBranchLookups(octave);
  const focus = () => page.evaluate(() => (globalThis as any).dispatchEvent(new Event("focus")));
  await focus();
  await expect.poll(held).toBe(1);
  await expect(button(octave, "Start")).toBeDisabled({ timeout: 2000 });
  await expect(field(page, "Merge into")).toHaveText("release");
  await page.getByRole("textbox", { name: "Goal" }).press("ControlOrMeta+Enter");
  await expect(dialog(octave, "Quick fix")).toBeVisible();
  await releaseLast();
  await expect(button(octave, "Start")).toBeEnabled();
  git(root, "branch", "-m", "release", "renamed");
  await focus();
  await expect.poll(held).toBe(1);
  await expect(button(octave, "Start")).toBeDisabled();
  await releaseLast();
  await expect(dialog(octave, "Quick fix").getByRole("alert")).toContainText("release");
  await expect(button(octave, "Start")).toBeDisabled();
  expect((await workspace(octave)).implementations).toHaveLength(0);
  await octave.quit();
});

/** The message, Cancel and the main button share one line, and the two buttons stay at its end. */
async function expectFooterAligned(launch: Locator) {
  const footer = (await launch.locator("footer").boundingBox())!;
  const cancel = (await launch.getByRole("button", { name: "Cancel", exact: true }).boundingBox())!;
  const main = (await launch.locator("footer .primary").boundingBox())!;
  const message = (await launch.locator("footer > [role=alert]").boundingBox())!;
  expectNear(main.x + main.width, footer.x + footer.width);
  expectNear(cancel.x + cancel.width + 8, main.x);
  expectNear(cancel.y + cancel.height / 2, main.y + main.height / 2);
  expect(message.x).toBeGreaterThanOrEqual(footer.x - 1);
  expect(message.x + message.width).toBeLessThanOrEqual(cancel.x);
  return { cancel, main };
}

test("the main button of a launch stays readable while it waits, after a failure and beside a long message", async ({ lab, agents }) => {
  const root = createApp(lab);
  const long = "release-of-the-orchard-with-a-name-that-needs-several-lines";
  git(root, "branch", long);
  const octave = await open(lab, agents, "launch-button", root);
  const { page } = octave;
  const capture = (name: string) => page.screenshot({ path: `test-reports/screenshots/launch-${name}.png`, animations: "disabled", scale: "css" });
  const startIn = (launch: Locator) => launch.locator("footer .primary");

  await test.step("an approved brief: each key and click starts once", async () => {
    await button(octave, "Discussion menu").click();
    await button(octave, "Decisions & brief history").click();
    await button(octave, "Edit brief").click();
    await page.getByRole("textbox", { name: "Goal" }).fill("Prices have a currency.");
    await button(octave, "Approve & implement").click();
    const launch = dialog(octave, "Implement now");
    await expect(field(page, "Start from")).toContainText("main · ");
    await expectPrimary(startIn(launch), (state) => capture(`brief-${state}`));
    const idle = await expectFooterAligned(launch);

    const launches = await holdLaunches(octave);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expectWaiting(startIn(launch));
    await expect(startIn(launch)).toHaveText(/Starting$/);
    await capture("brief-waiting");
    await page.keyboard.press("ControlOrMeta+Enter");
    await startIn(launch).click({ force: true });
    expect(await launches.asked()).toBe(1);
    await launches.fail();
    await expect(launch.locator("footer > [role=alert]")).toHaveText("Nothing was started. Try again.");
    await expect(launch.locator("footer > [role=alert]")).toHaveCSS("color", await warning(page));
    expect(await expectFooterAligned(launch)).toEqual(idle);
    await expectPrimary(startIn(launch));
    await page.mouse.move(0, 0);
    await capture("brief-failed");

    await startIn(launch).click();
    await expectWaiting(startIn(launch));
    expect(await launches.asked()).toBe(2);
    await launches.fail();
    await expect(startIn(launch)).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(launch).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  await test.step("a quick fix: a long message keeps the buttons where they are", async () => {
    await openQuickFix(octave, "Check the label");
    const launch = dialog(octave, "Quick fix");
    await expectPrimary(startIn(launch), (state) => state === "ready" ? capture("quick-fix-ready") : Promise.resolve());
    const idle = await expectFooterAligned(launch);
    await choose(page, "Start from", { value: `refs/heads/${long}` });
    git(root, "branch", "-m", long, "renamed");
    await page.evaluate(() => (globalThis as any).dispatchEvent(new Event("focus")));
    await expect(launch.locator("footer > [role=alert]")).toContainText(long);
    await expect(launch.locator("footer > [role=alert]")).toHaveCSS("color", await warning(page));
    await expect(startIn(launch)).toBeDisabled();
    await expect(startIn(launch)).toHaveCSS("opacity", "0.45");
    const blocked = await expectFooterAligned(launch);
    expect([blocked.cancel.x, blocked.main.x, blocked.main.width]).toEqual([idle.cancel.x, idle.main.x, idle.main.width]);
    await launch.locator("footer > [role=alert]").scrollIntoViewIfNeeded();
    await capture("quick-fix-long-message");
    await choose(page, "Start from", { value: "refs/heads/renamed" });
    await expectPrimary(startIn(launch));
  });
  await octave.quit();
});

/** As the browser computes it. */
const warning = (page: Page) => page.evaluate(() => {
  const { document, getComputedStyle } = globalThis as any;
  const probe = document.body.appendChild(document.createElement("i"));
  probe.style.color = "var(--warning)";
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color as string;
});

test("returning to a repository waits for its new branch list", async ({ lab, agents }) => {
  const { octave, page, first } = await twoRepositories(lab, agents);
  await page.getByRole("textbox", { name: "Goal" }).fill("Check the label");
  await expect(button(octave, "Start")).toBeEnabled();
  const { held, releaseLast } = await holdBranchLookups(octave);
  await choose(page, "Repository", "meadow");
  await expect.poll(held).toBe(1);
  git(first, "branch", "-m", "main", "changed");
  await choose(page, "Repository", "orchard");
  await expect.poll(held).toBe(2);
  await expect(button(octave, "Start")).toBeDisabled();
  await expect(field(page, "Start from")).toHaveCount(0);
  await releaseLast();
  await expect(field(page, "Start from")).toContainText("changed · ");
  await releaseLast();
  await expect(button(octave, "Start")).toBeEnabled();
  await expect(field(page, "Merge into")).toHaveText("changed");
  await octave.quit();
});

test("project setup suggestions stay grouped and only fill the command", async ({ lab, agents }) => {
  const { octave, page } = await openTwoRepositories(lab, agents);
  for (const repo of (await workspace(octave)).repositories.filter(repo => repo.projectId === fixtureIds.octave)) {
    writeFileSync(join(repo.path, "package.json"), JSON.stringify({ packageManager: "pnpm@10", scripts: {
      build: "echo build", install: "true", "bad;name": "false", ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["test:" + i, "true"])),
    } }));
  }
  await button(octave, "Octave menu").click();
  await button(octave, "Project settings").click();
  await page.locator(".setup-command summary").click();
  const input = page.getByRole("combobox", { name: /Run before/ });
  await input.focus();
  const list = page.getByRole("listbox", { name: "Suggested commands" });
  await expect(list.getByRole("group")).toHaveCount(2);
  await expect(list).not.toContainText("bad;name");
  await list.evaluate(el => { el.scrollTop = 80; });
  await octave.screenshot("E1-suggestions");
  await input.fill("build");
  await expect(list.getByRole("option")).toHaveCount(2);
  await input.press("Escape");
  await expect(input).toHaveValue("build");
  await input.press("ArrowUp");
  await input.press("Enter");
  await expect(input).toHaveValue("pnpm run build");
  const saved = async () => (await workspace(octave)).projects.find(p => p.id === fixtureIds.octave)?.setupCommand;
  await expect.poll(saved).toBe("pnpm run build");
  await button(octave, "Clear").click();
  await expect.poll(saved).toBe("");
  await octave.quit();
});

test("setup edits stay with their repository when switching in Quick fix", async ({ lab, agents }) => {
  const { octave, page } = await twoRepositories(lab, agents);
  await setUp(octave, "echo orchard");
  await choose(page, "Repository", "meadow");
  await expect(field(page, "Start from")).toContainText("main · ");
  const input = page.getByRole("textbox", { name: "Setup command" });
  await expect(input).toHaveCount(0);
  await setUp(octave, "echo meadow");
  await choose(page, "Repository", "orchard");
  await expect(input).toHaveValue("echo orchard");
  await choose(page, "Repository", "meadow");
  await expect(input).toHaveValue("echo meadow");
  await input.press("ControlOrMeta+Enter");
  await expect(dialog(octave, "Quick fix")).toBeVisible();
  expect((await workspace(octave)).implementations).toHaveLength(0);
  await page.getByRole("textbox", { name: "Goal" }).fill("Check the label");
  await expect(button(octave, "Start")).toBeEnabled();
  await octave.screenshot("quick-fix-shortcut");
  await input.focus();
  for (let press = 0; press < 2; press += 1) await page.keyboard.press("ControlOrMeta+Enter");
  await expect(dialog(octave, "Quick fix")).toHaveCount(0);
  await expect.poll(async () => (await workspace(octave)).implementations.length).toBe(1);
  await octave.quit();
});

test("each header button shows its shortcut, which opens and closes the same pane", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const octave = await open(lab, agents, "pane-shortcuts", createApp(lab));
  const { page } = octave;
  await openQuickFix(octave, "Fix the price");
  await start(octave);
  const claude = await agents.claude((await workspace(octave)).implementations[0]!.scope.markdown);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  write(claude.folder, { "src/price.ts": "export const price = 2;\n" });
  claude.says("The price is fixed.");
  claude.result([first], 100);
  claude.idle();
  await expect(octave.reply.last()).toHaveText("The price is fixed.");

  const pane = page.locator(".right-pane > aside");
  await expect(button(octave, "Studio")).toHaveCount(0);
  await page.getByTestId("thread").press("ControlOrMeta+Shift+s");
  await expect(pane).toHaveCount(0);
  const buttons = [["Goal", "g", "Goal"], ["Memory", "k", "Knowledge"], ["Review", "d", "Review code"], ["Terminal", "t", "Terminal"]] as const;
  const resize = async (width: number, height: number) => {
    await octave.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(w!, h!), [width, height]);
    await expect.poll(() => page.evaluate<number>("innerWidth")).toBe(width);
  };
  const thread = page.getByTestId("thread");

  await test.step("Review comes right after the whole terminal control, also with the Tab key", async () => {
    const controls = page.locator(".conversation > header .pane-buttons").getByRole("button");
    const order = ["Goal", "Memory", "Terminal", "Run a command", "Review"];
    await expect(controls).toHaveCount(order.length);
    for (const [index, name] of order.entries()) await expect(controls.nth(index)).toHaveAccessibleName(name);
    await controls.first().focus();
    for (const name of order.slice(1)) {
      await page.keyboard.press("Tab");
      await expect(button(octave, name)).toBeFocused();
    }
    await octave.screenshot("pane-shortcuts-order");
    const menu = page.getByRole("group", { name: "Saved commands" });
    await button(octave, "Run a command").click();
    await expect(menu).toBeInViewport({ ratio: 1 });
    await octave.screenshot("pane-shortcuts-run-menu");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });

  await test.step("the key does what a click does", async () => {
    await thread.focus();
    for (const [name, key, title] of buttons) {
      await expect(button(octave, name)).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.press(`ControlOrMeta+Shift+${key}`);
      await expect(pane).toHaveAccessibleName(title);
      await expect(button(octave, name)).toHaveAttribute("aria-pressed", "true");
      await paneSettled(page);
      await octave.screenshot(`pane-shortcuts-${name.toLowerCase()}`);
      await button(octave, name).click();
      await expect(pane).toHaveCount(0);
      await button(octave, name).click();
      await expect(pane).toHaveAccessibleName(title);
      await page.keyboard.press(`ControlOrMeta+Shift+${key}`);
      await expect(pane).toHaveCount(0);
    }
    // One pane takes the place of another, and its own keys and focus do not get in the way.
    for (const [, key, title] of buttons) {
      await page.keyboard.press(`ControlOrMeta+Shift+${key}`);
      await expect(pane).toHaveAccessibleName(title);
      await paneSettled(page);
    }
    // The last one is the terminal, which hands on what belongs to Octave.
    await expect(page.locator(".terminal-screen textarea")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Shift+d");
    await expect(pane).toHaveAccessibleName("Review code");
    await page.getByRole("group", { name: "View", exact: true }).getByRole("button").first().focus();
    await page.keyboard.press("ControlOrMeta+Shift+d");
    await expect(pane).toHaveCount(0);
  });

  await test.step("a held key counts once", async () => {
    await thread.focus();
    await page.keyboard.down("ControlOrMeta");
    await page.keyboard.down("Shift");
    for (let count = 0; count < 4; count += 1) await page.keyboard.down("k");
    for (const key of ["k", "Shift", "ControlOrMeta"]) await page.keyboard.up(key);
    await paneSettled(page);
    await expect(pane).toHaveAccessibleName("Knowledge");
    await page.keyboard.press("ControlOrMeta+Shift+k");
    await expect(pane).toHaveCount(0);
  });

  await test.step("typing, menus and dialogs keep their keys", async () => {
    const nothing = async (except?: string) => {
      for (const [, key] of buttons) {
        if (key !== except) await page.keyboard.press(`ControlOrMeta+Shift+${key}`);
      }
      await expect(page.locator(".right-pane")).toHaveCount(0);
    };
    await octave.message.fill("Half a thought");
    await nothing("d");
    await expect(octave.message).toHaveValue("Half a thought");
    await octave.message.fill("");
    await button(octave, "Discussion menu").click();
    await nothing();
    await button(octave, "Rename").click();
    await expect(page.getByRole("textbox", { name: "Discussion name" })).toBeFocused();
    await nothing();
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+n");
    await expect(dialog(octave, "New discussion")).toBeVisible();
    await dialog(octave, "New discussion").getByRole("button").last().focus();
    await nothing();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
  });

  /** On one line in every size. The labels and keys go together, and then both are in the tooltip. */
  const inSight = async (names: string[], hasLabels: boolean) => {
    for (const name of names) {
      await expect(button(octave, name)).toBeInViewport({ ratio: 1 });
      await expect(button(octave, name)).toHaveAttribute("data-tip", new RegExp(`^${name} \\S+`));
      if (hasLabels) await expect(button(octave, name).locator("kbd")).toBeInViewport({ ratio: 1 });
      else {
        await expect(button(octave, name).locator("kbd")).toBeHidden();
        await expect(button(octave, name).locator("svg")).toBeInViewport({ ratio: 1 });
      }
    }
    expect(await page.locator(".conversation > header").evaluate((header: any) => {
      const area = header.getBoundingClientRect();
      const parts = [...header.querySelectorAll("strong, .header-action, .terminal-caret, .header-action kbd")].map((part: any) => part.getBoundingClientRect()).filter(({ width }) => width > 0);
      return header.scrollWidth <= header.clientWidth && parts.every(({ left, right, top, bottom }) => left >= area.left && right <= area.right && top >= area.top && bottom <= area.bottom);
    })).toBe(true);
    expect((await page.locator(".conversation > header strong").boundingBox())!.width).toBeGreaterThanOrEqual(40);
  };
  const names = buttons.map(([name]) => name);
  const sizes = async (suffix: string) => {
    for (const width of [1340, 1000, 860, 760]) {
      await resize(width, 700);
      await inSight(names, width === 1340);
      await octave.screenshot(`pane-shortcuts-${width}${suffix}`);
    }
    // Beside the review, the conversation is at its narrowest.
    await resize(1100, 700);
    await button(octave, "Review").click();
    await paneSettled(page);
    await page.mouse.move(0, 0);
    await inSight(names, false);
    await octave.screenshot(`pane-shortcuts-beside${suffix}`);
    await button(octave, "Review").click();
    await expect(pane).toHaveCount(0);
  };
  await test.step("the buttons stay on one line at every width, with their keys while there is room", () => sizes(""));

  await test.step("other systems use Ctrl+Shift", async () => {
    await page.addInitScript("Object.defineProperty(navigator, 'platform', { get: () => 'Win32' })");
    await page.reload();
    await row(octave, "Fix the price").last().click();
    await expect(button(octave, "Goal").locator("kbd")).toHaveText("Ctrl+Shift+G");
    await expect(button(octave, "Review")).toHaveAttribute("aria-keyshortcuts", "Control+Shift+D");
    await thread.focus();
    await page.keyboard.press("Control+Shift+k");
    await expect(pane).toHaveAccessibleName("Knowledge");
    await page.keyboard.press("Control+Shift+k");
    await expect(pane).toHaveCount(0);
    await sizes("-ctrl");
  });

  await test.step("a disabled button has a disabled key", async () => {
    await resize(1340, 808);
    await octave.app.evaluate(({ app }) => void process.kill(app.getAppMetrics().find(({ name }) => name === "Octave Core")!.pid, "SIGKILL"));
    await expect(button(octave, "Review")).toBeDisabled();
    await thread.focus();
    await page.keyboard.press("Control+Shift+d");
    await expect(page.locator(".right-pane")).toHaveCount(0);
    await octave.screenshot("pane-shortcuts-disabled");
    await page.keyboard.press("Control+Shift+g");
    await expect(pane).toHaveAccessibleName("Goal");
  });
  await octave.quit();
});

test("a failed setup waits for the person, and the agent starts only after that", async ({ lab, agents }) => {
  const root = createApp(lab);
  const before = original(root);
  const octave = await open(lab, agents, "setup", root);
  await openQuickFix(octave, "Fix the setup");
  await setUp(octave, "echo run >> runs.txt; echo 'cannot find module shop'; exit 7");
  await start(octave);

  await expect(issue(octave)).toContainText("The setup failed with exit code 7");
  await expect(octave.page.getByLabel("Output of the setup")).toContainText("cannot find module shop");
  await expect(row(octave, "Fix the setup")).toContainText("Setup failed");
  await octave.message.fill("Are you there?");
  await expect(hint(octave)).toHaveText("You can write to the agent after it has started.");
  await expect(button(octave, "Send")).toBeDisabled();
  await octave.screenshot("11-setup-failed");
  await test.step("the smallest window has everything in reach", async () => {
    const resize = (width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(w!, h!), [width, height]);
    await resize(720, 480);
    for (const name of ["Goal", "Memory", "Review"]) await expect(button(octave, name)).toBeInViewport({ ratio: 1 });
    const proceed = button(octave, "Continue without setup");
    // Nearest-edge scrolling can leave a fraction of a pixel clipped.
    await proceed.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await expect(proceed).toBeInViewport({ ratio: 1 });
    await octave.screenshot("17-small-window");
    await resize(1340, 808);
  });
  expect(agents.claudes.filter(({ received }) => received.length > 0)).toEqual([]);

  const runs = () => {
    const worktrees = git(root, "worktree", "list", "--porcelain").match(/^worktree .+$/gm)!.map((line) => line.slice(9));
    return readFileSync(join(worktrees.find((path) => path !== root)!, "runs.txt"), "utf8").trim().split("\n").length;
  };
  expect(runs()).toBe(1);
  await button(octave, "Run setup again").click();
  await expect.poll(runs).toBe(2);
  await expect(issue(octave)).toContainText("exit code 7");
  await button(octave, "Continue without setup").click();
  const claude = await agents.claude("Fix the setup");
  await claude.message(1);
  expect(runs()).toBe(2);
  await expect(issue(octave)).toHaveCount(0);
  await expect(octave.message).toHaveValue("Are you there?");
  await expect(octave.page.getByText("The setup was left out")).toBeVisible();
  expect(original(root)).toEqual(before);
  await octave.quit();
});

test("a denied command stays undone, and the work survives Stop, another discussion and another provider", async ({ lab, agents }) => {
  const root = createApp(lab);
  const before = original(root);
  const octave = await open(lab, agents, "switch", root);
  await openQuickFix(octave, "Clean up the shop");
  await start(octave);
  const claude = await agents.claude("Clean up the shop");
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  write(claude.folder, { "src/legacy.ts": "export const legacy = false;\n" });

  const push = { name: "Bash", input: { command: "git push origin HEAD" } };
  claude.usesTool("push", push);
  const asked = claude.asks("push", push);
  await octave.permission.getByRole("button", { name: "Deny" }).click();
  expect(await asked).toMatchObject({ behavior: "deny" });
  claude.toolEnds("push");
  claude.says("Then I do not push.");
  await expect(octave.reply.last()).toHaveText("Then I do not push.");

  await octave.row("OES", "Passenger types").click();
  await row(octave, "Clean up the shop").click();
  await button(octave, "Stop").click();
  await claude.interrupted();
  claude.aborted([first], 50);
  claude.idle();
  await expect(octave.page.getByText("Stopped. What arrived until then is kept.")).toBeVisible();
  expect(readFileSync(join(claude.folder, "src/legacy.ts"), "utf8")).toContain("false");

  await test.step("Codex goes on in the same checkout, and gets the goal again", async () => {
    await chooseModel(octave.page, "Model for this discussion", "Codex default");
    await expect.poll(async () => (await workspace(octave)).discussions.find(({ title }) => title === "Clean up the shop")!.agent?.backendId).toBe("codex");
    await octave.message.fill("Finish it.");
    await octave.message.press("ControlOrMeta+Enter");
    const codex = await agents.codex("Finish it.");
    const next = await codex.started(1);
    expect(codex.thread["cwd"]).toBe(claude.folder);
    expect(next.text).toContain("<scope>\nClean up the shop\n</scope>");
    expect(readFileSync(join(claude.folder, "src/legacy.ts"), "utf8")).toContain("false");
    codex.records(next);
    codex.says(next.turnId, "It is finished.");
    codex.uses(next.turnId, 100);
    codex.completes(next.turnId);
    await expect(octave.reply.last()).toHaveText("It is finished.");
    await octave.screenshot("12-another-provider");
  });
  expect(original(root)).toEqual(before);
  await octave.quit();
});

test("a crash repeats neither the setup nor the message", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const root = createApp(lab);
  const before = original(root);
  let octave = await open(lab, agents, "crash", root);
  const counter = join(lab.root, "setups.txt");

  await openQuickFix(octave, "Slow setup");
  await setUp(octave, `echo run >> '${counter}'; echo half; sleep 60`);
  await start(octave);
  await expect(octave.page.getByLabel("Output of the setup")).toContainText("half");
  await octave.screenshot("13-setup-runs");
  await octave.crash();

  octave = await open(lab, agents, "crash");
  await row(octave, "Slow setup").click();
  await expect(issue(octave)).toContainText("Octave ended while the setup ran");
  await octave.screenshot("14-setup-unclear");
  expect(readFileSync(counter, "utf8")).toBe("run\n");
  await button(octave, "Continue without setup").click();
  const claude = await agents.claude("Slow setup");
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  claude.says("I started.");
  write(claude.folder, { "src/half.ts": "export const half = 1;\n" });
  // Nobody can check this one, so the work does not go on by itself.
  claude.usesTool("push", { name: "Bash", input: { command: "git push origin HEAD" } });
  await expect(octave.reply.last()).toHaveText("I started.");
  await expect.poll(async () => (await workspace(octave)).runs.some(({ activity }) => activity?.some(({ title }) => title.includes("git push")))).toBe(true);
  octave.crashRunner();
  await octave.crash();

  const messages = agents.claudes.flatMap(({ received }) => received).length;
  const leftovers = Array.from({ length: 6 }, () => spawn("sleep", ["90"], { cwd: claude.folder }));
  const warning = () => octave.page.getByRole("region", { name: "Checkout warning" });
  const closed = leftovers.map((child) => once(child, "close"));
  try {
    await Promise.all(leftovers.map((child) => once(child, "spawn")));
    octave = await open(lab, agents, "crash");
    await row(octave, "Slow setup").click();
    const summary = warning().locator("summary");
    await expect(summary).toHaveText("Show all 6 processes", { timeout: 30_000 });
    await summary.click();
    const group = warning().getByRole("listitem").filter({ hasText: "sleep (PIDs" });
    await expect(group).toBeVisible();
    for (const child of leftovers) await expect(group).toContainText(String(child.pid));

    await expect(octave.page.getByText("Octave cannot check whether it took effect")).toBeVisible();
    await expect(warning()).toContainText("You can keep prompting");
    await expect(row(octave, "Slow setup")).not.toContainText("Blocked");
    await octave.message.fill("What is in half.ts?");
    await octave.screenshot("checkout-warning");
    await expectBannerAligned(octave, warning(), "banner-warning");
    await summary.click();
    await expect(group).toBeHidden();
    await expectBannerAligned(octave, warning(), "banner-warning-closed");
    await summary.click();
    await button(octave, "Send").click();
    const question = await agents.claude("What is in half.ts?");
    expect(question.folder).toBe(claude.folder);
    const prompt = await question.message(1);
    question.takes(prompt);
    question.init();
    await expect(button(octave, "Check again")).toBeDisabled();
    question.says("It exports half.");
    question.result([prompt], 100);
    question.idle();
    await expect(octave.reply.last()).toHaveText("It exports half.");
    await expect(button(octave, "Stop")).toBeHidden();
    await expect(group).toBeVisible();
    await octave.message.fill("Add a second export.");
    await octave.message.press("ControlOrMeta+Enter");
    const next = await agents.claude("Add a second export.");
    expect(next.folder).toBe(claude.folder);
    expect(next.resumed).toBe(question.sessionId);
    const edit = await next.message(1);
    next.takes(edit);
    next.init();
    write(next.folder, { "src/second.ts": "export const second = 2;\n" });
    next.says("Added the second export.");
    next.result([edit], 100);
    next.idle();
    await expect(octave.reply.last()).toHaveText("Added the second export.");
    await expect(button(octave, "Stop")).toBeHidden();
    await expect(group).toBeVisible();
    await octave.screenshot("checkout-follow-up");
    expect(agents.claudes.flatMap(({ received }) => received)).toHaveLength(messages + 2);
    expect(readFileSync(join(claude.folder, "src/half.ts"), "utf8")).toContain("half");
    expect(readFileSync(join(claude.folder, "src/second.ts"), "utf8")).toContain("second");
  } finally {
    for (const child of leftovers) child.kill();
    await Promise.all(closed);
  }
  await button(octave, "Check again").click();
  await expect(warning()).toHaveCount(0, { timeout: 20_000 });
  expect(agents.claudes.flatMap(({ received }) => received)).toHaveLength(messages + 2);
  expect(readFileSync(counter, "utf8")).toBe("run\n");
  expect(original(root)).toEqual(before);
  await octave.quit();
});

test("an implementation whose agent ended goes on in its checkout, and asks again for what it may do", async ({ lab, agents }) => {
  const root = createApp(lab);
  const before = original(root);
  let octave = await open(lab, agents, "goes-on", root);
  const counter = join(lab.root, "setups.txt");
  await openQuickFix(octave, "Add a currency");
  await setUp(octave, `echo run >> '${counter}'`);
  await start(octave);
  const claude = await agents.claude("Add a currency");
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  claude.says("I add it.");
  claude.usesTool("edit", { name: "Edit", input: { file_path: join(claude.folder, "src/price.ts"), old_string: "1", new_string: "2" } });
  write(claude.folder, { "src/price.ts": "export const price = 2;\n" });
  claude.toolEnds("edit");
  const push = { name: "Bash", input: { command: "git push origin HEAD" } };
  claude.usesTool("push", push);
  void claude.asks("push", push);
  await expect(octave.permission).toBeVisible();
  const latest = async () => {
    const { discussionId } = await implementationOf(octave, "Add a currency");
    return (await workspace(octave)).runs.findLast((run) => run.discussionId === discussionId)!;
  };
  const { id } = await latest();
  octave.crashRunner();
  await octave.app.close();

  // The desktop is closed, and the work goes on.
  const next = await agents.claude((text) => text.includes("Your last turn ended early"));
  const rest = await next.message(1);
  expect(next).toMatchObject({ folder: claude.folder, resumed: claude.sessionId, mode: claude.mode });
  expect(rest.text).toMatch(/Do not repeat them: \[.*price\.ts/);
  expect(rest.text).not.toContain("git push");
  next.takes(rest);
  next.init();
  next.usesTool("push", push);
  const decision = next.asks("push", push);
  octave = await lab.open("goes-on", { agents: agents.access });
  // The menu of a row covers its middle while the pointer is above it.
  await row(octave, "Add a currency").dispatchEvent("click");
  // The first request is over, and only the new one can be answered.
  const deny = octave.permission.getByRole("button", { name: "Deny" });
  await expect(deny).toHaveCount(1);
  await deny.click();
  expect(await decision).toMatchObject({ behavior: "deny" });
  next.toolEnds("push");
  next.says("The currency is there.");
  next.result([rest], 100);
  next.idle();
  await expect(octave.reply.last()).toHaveText("The currency is there.");
  await expect(button(octave, "Stop")).toBeHidden();
  expect(await latest()).toMatchObject({ id, status: "completed" });
  expect(agents.claudes.flatMap(({ received }) => received)).toHaveLength(2);
  expect(readFileSync(counter, "utf8")).toBe("run\n");
  expect(readFileSync(join(claude.folder, "src/price.ts"), "utf8")).toContain("2");
  expect(original(root)).toEqual(before);
  await octave.quit();
});

test("without its checkout or on another base, nothing is sent until the person decides", async ({ lab, agents }) => {
  const root = createApp(lab);
  const octave = await open(lab, agents, "missing", root);
  const broken = `${root}-broken`;
  await openQuickFix(octave, "Lose the checkout");
  await setUp(octave, `test ! -e '${broken}'`);

  await test.step("the branch moves while the dialog is open", async () => {
    write(root, { "src/new.ts": "export {};\n" });
    git(root, "stash", "push", "--quiet", "--staged");
    git(root, "add", "src/new.ts");
    git(root, "commit", "--quiet", "--message", "Meanwhile");
    await start(octave);
    await expect(issue(octave)).toContainText("The branch has moved");
    await octave.screenshot("15-base-moved");
    await issue(octave).getByRole("button", { name: `Start from ${git(root, "rev-parse", "main").slice(0, 7)}` }).click();
  });
  const claude = await agents.claude("Lose the checkout");
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  write(claude.folder, { "src/kept.ts": "export const kept = true;\n" });
  git(claude.folder, "add", "--all");
  git(claude.folder, "commit", "--quiet", "--message", "Keep this");
  claude.says("Done.");
  claude.result([first], 100);
  claude.idle();
  await expect(octave.reply.last()).toHaveText("Done.");
  await expect(button(octave, "Stop")).toBeHidden();
  const before = original(root);

  const away = `${claude.folder}-away`;
  await expect.poll(() => octave.diagnostics().filter(({ name }) => name === "workspace.released").length).toBe(2);
  renameSync(claude.folder, away);
  await octave.message.fill("One more.");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(issue(octave)).toContainText("The checkout is not there any more");
  await expect(row(octave, "Lose the checkout")).toContainText("Blocked");
  expect(agents.claudes.some(({ received }) => received.some(({ text }) => text.endsWith("One more.")))).toBe(false);
  await octave.screenshot("16-checkout-missing");
  const review = await openReview(octave);
  await expect(review.getByText("This repository cannot be read")).toBeVisible();
  await review.getByRole("button", { name: "Close review" }).click();

  // The new checkout has nothing that the setup made, so it runs again.
  writeFileSync(broken, "");
  await button(octave, "Make the checkout again").click();
  await expect(issue(octave)).toContainText("The setup failed with exit code 1");
  await expect(issue(octave)).toBeInViewport({ ratio: 1 });
  await expect(button(octave, "Send")).toBeDisabled();
  await octave.screenshot("18-setup-again");
  await expectBannerAligned(octave, octave.page.locator(".message-area .preparation"), "banner-preparation");
  rmSync(broken);
  await button(octave, "Run setup again").click();
  await expect(issue(octave)).toHaveCount(0);
  await expect(octave.page.getByText("Done.", { exact: true })).toBeVisible();
  expect(readFileSync(join(claude.folder, "src/kept.ts"), "utf8")).toContain("kept");
  await octave.message.fill("Are you back?");
  await expect(button(octave, "Send")).toBeEnabled();
  await octave.message.press("ControlOrMeta+Enter");
  const next = await agents.claude("Are you back?");
  expect(next.folder).toBe(claude.folder);
  expect(original(root)).toEqual(before);
  await octave.quit();
});

test("cancel leaves Standard intact, a project change cannot relabel a running Auto session, and a restart keeps the choice", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "permissions", createApp(lab));
  const { page } = octave;
  const mode = field(page, "Permissions");
  await openQuickFix(octave, "Check prices");
  await choose(page, "Permissions", { value: "auto" });
  await dialog(octave, "Quick fix").getByRole("button", { name: "Cancel" }).click();
  await openQuickFix(octave, "Check prices");
  await expect(mode).toHaveText("Standard");
  await octave.screenshot("standard-permissions");
  await choose(page, "Permissions", { value: "auto" });
  await start(octave);
  const claude = await agents.claude("Check prices");
  const first = await claude.message(1);
  expect(claude.mode).toBe("auto");
  expect(await page.evaluate((id) => (globalThis as unknown as Window).octave.setProjectPermissions(id, false), fixtureIds.octave)).toEqual({ status: "accepted" });
  claude.takes(first);
  claude.init();
  claude.says("Checking prices.");
  await expect(octave.reply.last()).toContainText("Checking prices.");
  await expect(mode).toBeEnabled();
  await expect(mode).toHaveText("Auto");
  const push = { name: "Bash", input: { command: "git push origin HEAD" } };
  claude.usesTool("push", push);
  const asked = claude.asks("push", push);
  await expect(octave.permission).toBeVisible();
  for (const value of ["ask", "auto", "ask"]) {
    await choose(page, "Permissions", { value });
    await expect(mode).toHaveText(value === "auto" ? "Auto" : "Standard");
    expect(claude.mode).toBe(value === "auto" ? "auto" : "acceptEdits");
    await expect(octave.permission).toBeVisible();
  }
  await octave.permission.getByRole("button", { name: "Deny" }).click();
  expect(await asked).toMatchObject({ behavior: "deny" });
  claude.toolEnds("push");
  claude.refuseModeChange = true;
  await choose(page, "Permissions", { value: "auto" });
  await expect(page.getByText("Auto applies next run.")).toBeVisible();
  await expect(mode).toHaveText("Standard");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("Auto applies next run.")).toHaveCount(0);
  expect(claude.mode).toBe("acceptEdits");
  claude.result([first], 300);
  claude.idle();
  await expect(mode).toBeEnabled();
  await expect(mode).toHaveText("Standard");
  await choose(page, "Permissions", { value: "auto" });
  await expect(mode).toHaveText("Auto");
  await octave.quit();

  const again = await lab.open("permissions", { agents: agents.access });
  await row(again, "Check prices").click();
  await expect(field(again.page, "Permissions")).toHaveText("Auto");
  await expect(issue(again)).toHaveCount(0);
  await choose(again.page, "Permissions", { value: "ask" });
  await expect(field(again.page, "Permissions")).toHaveText("Standard");
  await again.quit();
});

test("the inline brief and its mockup stay as they were approved", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const octave = await open(lab, agents, "inline-brief", createApp(lab));
  const { page } = octave;
  const studio = join(lab.root, "profiles", "inline-brief", "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio", "resume");
  const draw = (words: string) => {
    write(studio, { "design.json": JSON.stringify({ title: `Resume ${words}` }), "index.html": `<!doctype html><title>Resume work</title><style>body{margin:0;padding:40px;background:#f5f5fc;font:15px system-ui}main{max-width:460px;margin:auto;padding:24px;border:1px solid #e1e3f0;border-radius:12px;background:white}</style><main><h3>Resume work</h3><p>${words}</p><button onclick="this.textContent='Restored'">Continue discussion</button></main>` });
  };
  const ask = async (words: string) => {
    await octave.message.fill(words);
    await octave.message.press("ControlOrMeta+Enter");
    const claude = await agents.claude(words);
    const message = await claude.message(1);
    if (!claude.resumed) claude.takes(message);
    claude.init();
    return () => {
      claude.says("Done.");
      claude.result([message], 200);
      claude.idle();
    };
  };
  const finish = await ask("Draw it.");
  draw("As approved");
  finish();
  await expect.poll(async () => (await workspace(octave)).designs.revisions.length).toBe(1);
  await expect(button(octave, "Stop")).toBeHidden();

  const goal = "When someone reopens Octave, bring them back to the project and discussion they were **working in**. Remember the selected discussion separately for each project.\n\nRead [the notes](https://example.com/notes) first.\n\n### Storage\n\n- Keep it on this device.";
  const checks = ["Switch between two projects. Each opens its last selected discussion.", "Quit and reopen Octave. The same project and discussion are selected.", "If the discussion was removed, show the project’s discussion list."];
  await page.evaluate(async ([discussionId, empty, goal, checks]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    const { designs } = await bridge.getWorkspace();
    const [design] = designs.revisions;
    await bridge.designs.approve("approval-1", design!.id);
    const brief = { ...empty, goal, acceptanceChecks: checks, parked: "Syncing selections across devices.", artifacts: [{ id: design!.directionId, kind: "design", label: "A1", revision: design!.id }] };
    await bridge.saveBrief(discussionId, brief);
  }, [fixtureIds.diagnostics, emptyBrief, goal, checks.join("\n")] as const);
  // A window knows its own edits, but not those that go past it.
  await page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  await openHandoff(octave.page);
  await button(octave, "Approve & start").click();
  const implementing = await agents.claude("Implement the approved brief “Agent diagnostics” (Ready 1).");
  const first = await implementing.message(1);
  implementing.takes(first);
  implementing.init();
  implementing.says("I’ll trace how Octave stores the selected discussion.");
  implementing.result([first], 200);
  implementing.idle();
  await expect(octave.reply.last()).toContainText("I’ll trace");
  const { scope } = await implementationOf(octave, "Agent diagnostics");
  expect(scope.markdown).toContain(goal);

  // The planning discussion goes on: another page under the same ID, another name and another brief.
  await octave.row("Octave", "Agent diagnostics").first().click();
  const finishAgain = await ask("Change it.");
  draw("Changed later");
  finishAgain();
  await expect.poll(async () => (await workspace(octave)).designs.revisions[0]!.title).toBe("Resume Changed later");
  await page.evaluate(async (discussionId) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.saveBrief(discussionId, { ...(await bridge.getWorkspace()).briefs[discussionId]!, goal: "Something else" });
  }, fixtureIds.diagnostics);
  await page.locator(".sessions .discussion").click();

  const card = page.getByRole("region", { name: "Implementation brief" });
  const rest = card.locator(".brief-rest");
  const toggle = card.locator(".brief-toggle");
  const thread = page.getByTestId("thread");
  await test.step("it starts with its opening paragraph", async () => {
    await expect(card.getByText("When someone reopens Octave")).toBeVisible();
    await expect(toggle).toHaveText("Read full brief");
    await expect(rest).toHaveAttribute("inert");
    await expect.poll(async () => (await rest.boundingBox())!.height).toBeLessThan(1);
    await octave.screenshot("inline-brief-collapsed");
  });

  await test.step("it unfolds in place, also after a change of mind on the way", async () => {
    const top = async () => (await card.boundingBox())!.y;
    const place = await top();
    // Playwright scrolls to a button before it clicks, and this one moves. On the way back, Octave scrolls it out of the fade.
    for (let click = 0; click < 2; click += 1) await toggle.dispatchEvent("click");
    await expect.poll(async () => (await rest.boundingBox())!.height).toBeLessThan(1);
    await toggle.dispatchEvent("click");
    await expect(card.getByRole("heading", { name: "Parked for later" })).toBeVisible();
    // What is being read stays where it is, also with a reply below.
    expectNear(await top(), place);
  });

  await test.step("the whole brief reads as text", async () => {
    await expect(toggle).toHaveText("Show less");
    for (const name of ["Storage", "Acceptance checks", "Parked for later"]) await expect(card.getByRole("heading", { name })).toBeVisible();
    await expect(card.getByRole("listitem")).toHaveText(["Keep it on this device.", ...checks, "Syncing selections across devices."]);
    await expect(card.getByRole("checkbox")).toHaveCount(0);
    const words = await card.innerText();
    expect(words).not.toMatch(/\*\*|^#|\[ \]|^- |studio-|direction-|Something else/m);
    await thread.evaluate((element) => element.scrollTo(0, 0));
    await octave.screenshot("inline-brief-expanded");
    await thread.evaluate((element) => element.scrollTo(0, 60));
    const fades = await fadesOf(thread);
    expect(Math.min(fades.top!, fades.bottom!)).toBeGreaterThan(0);
    await page.screenshot({ path: "test-reports/screenshots/fade-implementation.png" });
    await thread.evaluate((element) => element.scrollTo(0, 0));
    await card.getByRole("link", { name: "the notes" }).click();
    await expect(page.getByRole("dialog", { name: "Link address" })).toContainText("https://example.com/notes");
    await page.keyboard.press("Escape");
  });

  await test.step("the copy is the approved Markdown", async () => {
    // The real clipboard belongs to the person, and tests that run at the same time share it.
    await octave.app.evaluate(({ clipboard }) => {
      clipboard.writeText = ((text: string) => Object.assign(globalThis, { copied: text })) as unknown as typeof clipboard.writeText;
    });
    await button(octave, "Copy brief").click();
    await expect(button(octave, "Copied")).toBeVisible();
    expect(await octave.app.evaluate(() => (globalThis as unknown as { copied: string }).copied)).toBe(scope.markdown);
  });

  await test.step("the mockup is the one of the approval, and it works", async () => {
    const mockup = button(octave, "Resume work");
    await mockup.click();
    const pane = page.getByRole("complementary", { name: "Approved mockup" });
    const view = pane.frameLocator("iframe");
    await expect(view.getByText("As approved")).toBeVisible();
    await expect(pane).toContainText("Mockup · Ready 1");
    await expect(button(octave, "Close mockup")).toBeFocused();
    await expect(mockup).toHaveAttribute("aria-pressed", "true");
    await octave.screenshot("inline-brief-mockup");
    await paneSettled(page);
    await view.getByRole("button", { name: "Continue discussion" }).click();
    await expect(view.getByRole("button", { name: "Restored" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(mockup).toBeFocused();
    await expect(mockup).toHaveAttribute("aria-pressed", "false");
  });

  await test.step("folding it from below keeps its button in view", async () => {
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(760, 480));
    await toggle.scrollIntoViewIfNeeded();
    await toggle.click();
    await expect.poll(async () => (await rest.boundingBox())!.height).toBeLessThan(1);
    await expect(toggle).toBeInViewport({ ratio: 1 });
    await expectClear(thread, toggle);
    await thread.evaluate((element) => element.scrollTo(0, 0));
    await octave.screenshot("inline-brief-narrow");
    await button(octave, "Resume work").click();
    await expect(page.frameLocator(".mockup-pane iframe").getByText("As approved")).toBeVisible();
    await octave.screenshot("inline-brief-narrow-mockup");
    await button(octave, "Close mockup").click();
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1340, 840));
  });

  await test.step("without motion, it opens too", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await toggle.click();
    await expect(card.getByRole("heading", { name: "Parked for later" })).toBeVisible();
  });

  await test.step("the header shows the same brief, and the plan is one click away", async () => {
    await button(octave, "Brief").click();
    const pane = page.getByRole("complementary", { name: "Approved brief" });
    await expect(pane.getByRole("heading", { name: "Acceptance checks" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(button(octave, "Brief")).toHaveAttribute("aria-pressed", "true");
    await octave.screenshot("brief-pane");
    await page.keyboard.press("ControlOrMeta+Shift+b");
    await expect(pane).toHaveCount(0);
    // Goal is not there, so its key does nothing.
    await page.keyboard.press("ControlOrMeta+Shift+g");
    await expect(page.locator(".right-pane")).toHaveCount(0);
    await octave.screenshot("pane-shortcuts-brief");
    await page.keyboard.press("ControlOrMeta+Shift+b");
    await expect(pane).toBeVisible();
    await octave.message.fill("While reading");
    await octave.message.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(octave.message).toHaveValue("While reading");
    await octave.message.fill("");
    await button(octave, "Brief").click();
    await button(octave, "Close approved brief").press("Escape");
    await expect(pane).toHaveCount(0);
    await button(octave, "Brief").click();
    await button(octave, "Brief").click();
    await expect(pane).toHaveCount(0);
    await button(octave, "Brief").click();
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(760, 600));
    await octave.screenshot("brief-pane-narrow");
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1340, 840));
    await pane.getByRole("button", { name: "Resume work" }).click();
    await expect(pane).toHaveCount(0);
    await expect(page.frameLocator(".mockup-pane iframe").getByText("As approved")).toBeVisible();
    await button(octave, "Close mockup").click();
    await expect(button(octave, "Brief")).toBeFocused();
    await card.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.getByText("Change it.")).toBeVisible();
  });
});

test("compact handoff starts a separate checkout with the selected defaults", async ({ lab, agents }) => {
  const root = createApp(lab);
  const longName = "Luna extended context preview";
  agents.onAgent = (agent) => {
    if ("modelName" in agent) agent.modelName = longName;
  };
  const octave = await open(lab, agents, "compact", root);
  const { page } = octave;
  await openHandoff(octave.page);
  await button(octave, "Edit brief").click();
  await page.getByRole("textbox", { name: "Brief" }).fill("Show the currency next to each price. Keep the amount and its currency together.\n\n## Acceptance checks\n- Show a currency for each price.\n- Keep the original precision.\n- Use the selected currency.\n- Preserve the sort order.\n\n## Ruled out\n- Converting amounts.");
  await page.keyboard.press("Meta+Enter");
  await expect(button(octave, "Approve & start")).toBeEnabled();
  await expect(page.getByText("shop / main")).toBeVisible();
  await expect(page.getByText("Approved mockup")).toHaveCount(0);
  await chooseModel(page, "Implementation model", longName);
  await octave.screenshot("compact-configured");
  const footer = dialog(octave, "Handoff").locator("footer");
  await expect(footer.locator("kbd:visible")).toHaveCount(2);
  const centers = await footer.getByRole("region", { name: "Implementation settings" }).locator("button:visible").evaluateAll((buttons) => buttons.map((button) => {
    const rect = button.getBoundingClientRect();
    return rect.y + rect.height / 2;
  }));
  expect(centers).toHaveLength(4);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(4);
  await octave.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
    window!.setMinimumSize(1, 1);
    window!.setSize(380, 640);
  });
  await expect.poll(() => footer.evaluate((element) => element.clientWidth)).toBeLessThan(380);
  expect(await footer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await octave.screenshot("compact-narrow");
  await chooseModel(page, "Implementation model", "Haiku 5.5");
  await page.keyboard.press("Meta+Enter");
  const claude = await agents.claude("Implement the approved brief “Agent diagnostics” (Ready 1).");
  await claude.message(1);
  expect(claude.folder).not.toBe(root);
  expect((await workspace(octave)).implementations).toHaveLength(1);
});

for (const [size, checks] of [["short", 2], ["long", 60]] as const) {
  test(`the handoff keeps a ${size} brief in place while it fades out`, async ({ lab, agents }) => {
    const octave = await open(lab, agents, `fade-${size}`, createApp(lab));
    const { page } = octave;
    await openHandoff(octave.page);
    await button(octave, "Edit brief").click();
    await page.getByRole("textbox", { name: "Brief" }).fill(`Show the currency next to each price.\n\n## Acceptance checks\n${Array.from({ length: checks }, (_, index) => `- Price ${index + 1} shows its currency.`).join("\n")}`);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(button(octave, "Approve & start")).toBeEnabled();

    const handoff = page.locator("dialog.compact-brief");
    const scrolled = await handoff.locator("article").evaluate((article) => {
      article.scrollTop = 200;
      return article.scrollTop;
    });
    expect(scrolled).toBe(size === "long" ? 200 : 0);
    // Offsets leave out the scale of the fade.
    const layout = () => handoff.evaluate((element) => ({
      size: [element.offsetWidth, element.offsetHeight],
      parts: [...element.querySelectorAll(":scope > :is(header, article, footer)")].map((part: any) => [part.localName, part.offsetLeft, part.offsetTop, part.offsetWidth, part.offsetHeight]),
      scrolled: element.querySelector("article")!.scrollTop,
    }));
    const before = await layout();
    expect(before.parts.map(([name]) => name)).toEqual(["header", "article", "footer"]);
    await octave.screenshot(`handoff-${size}-open`);

    // The parts of the brief once fell on each other as soon as it began to fade out (6135571a). This holds the fade from
    // its first frame, so the test does not depend on timing.
    await handoff.evaluate((element) => {
      const hold = () => {
        if (element.open) return element.ownerDocument.defaultView!.requestAnimationFrame(hold);
        for (const animation of element.getAnimations({ subtree: true })) animation.pause();
        element.dataset["held"] = "";
      };
      hold();
    });
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(handoff).toHaveAttribute("data-held");
    for (const time of [0, 40, 175]) {
      await handoff.evaluate((element, currentTime) => {
        for (const animation of element.getAnimations({ subtree: true })) animation.currentTime = currentTime;
      }, time);
      expectNear(await layout(), before);
      const folder = process.env["OCTAVE_SCREENSHOTS"];
      if (folder && time === 40) await page.screenshot({ path: join(folder, `handoff-${size}-fading.png`) });
    }
    await handoff.evaluate((element) => {
      for (const animation of element.getAnimations({ subtree: true })) animation.play();
    });
    await expect(handoff).toHaveCount(0);
    const claude = await agents.claude("Implement the approved brief “Agent diagnostics” (Ready 1).");
    await claude.message(1);
    await octave.quit();
  });
}

test("reopening an active implementation keeps its checkout until the runner releases it", async ({ lab, agents }) => {
  const original = await open(lab, agents, "active", createApp(lab));
  await openQuickFix(original, "Check the currency");
  await start(original);
  const claude = await agents.claude((await workspace(original)).implementations[0]!.scope.markdown);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  const finish = claude.startReply("Checking");
  await expect(original.reply.last()).toHaveText("Checking");
  await original.app.close();
  finish(" the price.");
  const again = await open(lab, agents, "active");
  await row(again, "Check the currency").click();
  await expect(again.reply.last()).toHaveText("Checking the price.");
  await expect(issue(again)).toHaveCount(0);
  claude.result([first], 100);
  claude.idle();
  await expect(button(again, "Stop")).toBeHidden();
  await again.message.fill("Check tax too");
  await again.message.press("ControlOrMeta+Enter");
  const next = await agents.claude("Check tax too");
  expect(next.folder).toBe(claude.folder);
  expect(next.resumed).toBe(claude.sessionId);
  await again.quit();
});

test("agents work with the temporary folder of the system, and a run goes on after its disposable files are gone", async ({ lab, agents }) => {
  // The long name is what a person has in the profile of the installed app.
  const temporary = join(lab.root, "the temporary folder of the system");
  mkdirSync(temporary);
  const before = await open(lab, agents, "temporary", createApp(lab));
  await before.quit();
  const launch = { scenario: "busy-workspace", agents: agents.access, temporary } as const;
  let octave = await lab.open("temporary", launch);
  const { root } = octave.launch.profile;
  // Electron keeps its own. Its socket goes where the path is short, and with the run.
  expect(await octave.app.evaluate(({ app }) => app.getPath("temp"))).toBe(join(root, "tmp"));
  if (process.platform === "darwin") expect(readlinkSync(join(root, "user-data", "SingletonSocket")).startsWith(`${process.env["MAC_CHROMIUM_TMPDIR"]}/`)).toBe(true);

  await octave.row("Octave", "Agent diagnostics").click();
  for (const [agent, text] of [[claudeCode, "Ask Claude"], [codexAgent, "Ask Codex"]] as const) {
    await octave.page.evaluate(([discussion, choice]) => (globalThis as unknown as Window).octave.chooseAgent(discussion, choice), [fixtureIds.diagnostics, agent] as const);
    await octave.message.fill(text);
    await octave.message.press("ControlOrMeta+Enter");
    const played = agent === claudeCode ? await agents.claude(text) : await agents.codex(text);
    expect(played.temporary).toBe(temporary);
    await button(octave, "Stop").click();
    await expect(button(octave, "Stop")).toBeHidden();
  }

  // The discussion still has Codex.
  await openQuickFix(octave, "Check the rounding");
  await setUp(octave, `printenv TMPDIR > '${join(lab.root, "setup.txt")}'`);
  await start(octave);
  const codex = await agents.codex((await implementationOf(octave, "Check the rounding")).scope.markdown);
  expect(codex.temporary).toBe(temporary);
  expect(readFileSync(join(lab.root, "setup.txt"), "utf8").trim()).toBe(temporary);
  await button(octave, "Stop").click();
  await expect(button(octave, "Stop")).toBeHidden();

  await octave.row("Octave", "Agent diagnostics").click();
  await octave.page.evaluate(([discussion, choice]) => (globalThis as unknown as Window).octave.chooseAgent(discussion, choice), [fixtureIds.diagnostics, claudeCode] as const);
  await openQuickFix(octave, "Check the currency");
  await start(octave);
  const claude = await agents.claude((await implementationOf(octave, "Check the currency")).scope.markdown);
  expect(claude.temporary).toBe(temporary);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  const finish = claude.startReply("Checking");
  await expect(octave.reply.last()).toHaveText("Checking");
  await octave.app.close();
  // As macOS does after some days, and a person who cleans up.
  for (const path of [temporary, join(root, "tmp")]) rmSync(path, { recursive: true });
  mkdirSync(temporary);
  finish(" the price.");

  octave = await lab.open("temporary", launch);
  await row(octave, "Check the currency").click();
  await expect(octave.reply.last()).toHaveText("Checking the price.");
  await expect(issue(octave)).toHaveCount(0);
  claude.result([first], 100);
  claude.idle();
  await expect(button(octave, "Stop")).toBeHidden();
  await octave.message.fill("Check tax too");
  await octave.message.press("ControlOrMeta+Enter");
  const next = await agents.claude("Check tax too");
  expect([next.folder, next.resumed, next.temporary]).toEqual([claude.folder, claude.sessionId, temporary]);
  await octave.quit();
});

test("Stop reaches a runner while the agent is silent about a permission mode change", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "held", createApp(lab));
  await openQuickFix(octave, "Check the currency");
  await start(octave);
  const claude = await agents.claude((await workspace(octave)).implementations[0]!.scope.markdown);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  claude.says("Checking.");
  await expect(octave.reply.last()).toHaveText("Checking.");
  const held = Promise.withResolvers<void>();
  claude.holdModeChange = held.resolve;
  await choose(octave.page, "Permissions", { value: "auto" });
  await held.promise;
  await octave.message.fill("Also check tax");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.getByRole("group", { name: "Message on its way" })).toBeVisible();
  await button(octave, "Stop").click();
  await claude.interrupted();
  claude.aborted([first], 50);
  claude.idle();
  await expect(octave.page.getByText("Stopped. What arrived until then is kept.")).toBeVisible();
  await expect(octave.page.getByRole("region", { name: "Message not delivered" })).toContainText("Also check tax");
  expect(claude.received).toHaveLength(1);
  await octave.quit();
});

test("a partial flow reaches Implementation with both interactive pages in order", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "journey", createApp(lab));
  const { page } = octave;
  const studio = join(lab.root, "profiles", "journey", "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio");
  await octave.message.fill("Show the delivery flow.");
  await octave.message.press("ControlOrMeta+Enter");
  const agent = await agents.claude("Show the delivery flow.");
  const message = await agent.message(1);
  agent.takes(message);
  agent.init();
  for (const [index, title] of ["Address", "Review", "Confirmation"].entries()) {
    const flows = [{ name: "Delivery", order: index, action: ["Next", "Confirm", ""][index], change: ["Review opens.", "The delivery is confirmed.", ""][index] }];
    write(join(studio, title.toLowerCase(), "v1"), {
      "design.json": JSON.stringify({ title, flows }),
      "index.html": `<style>body{padding:42px;font:18px system-ui;color:#373654}</style><h1>${title}</h1><button onclick="this.textContent='Done'">Continue</button>`,
    });
  }
  agent.says("The three pages are ready.");
  agent.result([message], 200);
  agent.idle();
  await expect.poll(async () => (await workspace(octave)).designs.revisions.length).toBe(3);
  await page.evaluate(async ([id, empty]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    const { designs } = await bridge.getWorkspace();
    for (const page of designs.revisions.toReversed()) {
      if (page.title !== "Review") await bridge.designs.approve("approve-" + page.title, page.id);
    }
    await bridge.saveBrief(id, { ...empty, goal: "Complete a delivery." });
  }, [fixtureIds.diagnostics, emptyBrief] as const);
  await page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  await openHandoff(octave.page);
  await expect(page.getByText(/Missing · Review/).first()).toBeVisible();
  await expect(button(octave, "Approve & start")).toBeEnabled();
  await octave.screenshot("partial-handoff");
  await button(octave, "Approve & start").click();
  const implementing = await agents.claude("Implement the approved brief “Agent diagnostics” (Ready 1).");
  const first = await implementing.message(1);
  implementing.takes(first);
  implementing.init();
  implementing.says("I found both pages.");
  implementing.result([first], 200);
  implementing.idle();
  await expect(octave.reply.last()).toContainText("both pages");
  const { scope } = await implementationOf(octave, "Agent diagnostics");
  expect(scope.markdown).toMatch(/Address.*Missing · Review.*Confirmation/);
  const buttons = page.locator(".approved-brief .brief-mockups button");
  await expect(buttons).toHaveText([/[A-Z]1 · Address/, /[A-Z]1 · Confirmation/]);
  for (const [index, title] of ["Address", "Confirmation"].entries()) {
    await buttons.nth(index).click();
    await paneSettled(page);
    const frame = page.frameLocator(".mockup-pane iframe");
    await expect(frame.getByRole("heading")).toHaveText(title);
    await drawn(frame);
    await frame.getByRole("button").click();
    await expect(frame.getByRole("button")).toHaveText("Done");
  }
  await octave.screenshot("two-approved-pages");
  await octave.quit();
});

test("the handoff says that a named mockup stays behind, and starts with the brief alone", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "brief-only", createApp(lab));
  const { page } = octave;
  const handoff = dialog(octave, "Handoff");
  const notice = handoff.getByRole("region", { name: "Mockup inclusion" });
  const summary = handoff.getByRole("status", { name: "Goes to Implementation" });
  const approvals = async () => (await workspace(octave)).designs.approvals.filter(({ ended }) => !ended).length;
  const reopen = async () => {
    await page.reload();
    await octave.row("Octave", "Agent diagnostics").click();
    await openHandoff(octave.page);
  };

  await test.step("without mockups, there is no reminder", async () => {
    await page.evaluate(([id, empty]) => (globalThis as unknown as Window).octave.saveBrief(id, { ...empty, goal: "Show the prices as in A1.", acceptanceChecks: "Match A1 at wide and narrow widths." }), [fixtureIds.diagnostics, emptyBrief] as const);
    await reopen();
    await expect(button(octave, "Approve & start")).toBeEnabled();
    await expect(notice).toHaveCount(0);
    await expect(summary).toHaveCount(0);
  });

  await test.step("a mockup that the brief names is reported as left out", async () => {
    await page.evaluate(async (discussionId) => {
      const { designs } = (globalThis as unknown as Window).octave;
      for (const title of ["Price table", "Price cards"]) await designs.add({ revisionId: title.replace(" ", "-"), discussionId, title, html: `<style>body{padding:40px;font:24px system-ui}</style><h1>${title}</h1>`, source: { kind: "paste" }, place: { type: "separate" } });
    }, fixtureIds.diagnostics);
    await reopen();
    await expect(notice).toContainText("A1 is mentioned in the brief but won’t be sent");
    await expect(notice).toContainText("Price table");
    await expect(notice).not.toContainText("B1");
    await expect(summary).toHaveText("Brief only");
    await expect(button(octave, "Start with brief only")).toBeEnabled();
    await octave.screenshot("handoff-reminder");
  });

  await test.step("a preview approves nothing", async () => {
    await notice.getByRole("button", { name: "Preview A1" }).click();
    await expect(page.frameLocator('iframe[title="Preview of A1"]').getByRole("heading")).toHaveText("Price table");
    await page.waitForTimeout(200);
    await octave.screenshot("handoff-reminder-preview");
    // The keys of the handoff wait until the preview is closed.
    await page.keyboard.press("ControlOrMeta+Enter");
    await handoff.getByRole("dialog", { name: "A1 preview" }).getByRole("button", { name: "Close" }).click();
    await expect(summary).toHaveText("Brief only");
    expect(await approvals()).toBe(0);
    expect((await workspace(octave)).implementations).toHaveLength(0);
  });

  await test.step("an approval changes the summary at once, and undoing it brings the reminder back", async () => {
    await notice.getByRole("button", { name: "Approve A1" }).click();
    await expect(notice).toContainText("A1 will be included");
    await expect(summary).toHaveText("Brief + 1 mockup");
    await expect(button(octave, "Approve & start")).toBeEnabled();
    await expect(handoff.getByText("Approved mockup")).toHaveCount(0);
    expect(await approvals()).toBe(1);
    await octave.screenshot("handoff-included");
    await notice.getByRole("button", { name: "Undo approval" }).click();
    await expect(notice).toContainText("A1 is mentioned in the brief but won’t be sent");
    await expect(summary).toHaveText("Brief only");
    expect(await approvals()).toBe(0);
  });

  await test.step("an approval that fails says so, and nothing pretends to be included", async () => {
    await octave.app.evaluate(({ ipcMain }) => {
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      let failures = 1;
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", (event, input) => (input.type === "design.approve" && failures-- > 0 ? Promise.reject(new Error("Failed")) : original(event, input)));
    });
    await notice.getByRole("button", { name: "Approve A1" }).click();
    await expect(notice.getByRole("alert")).toHaveText("The approval was not saved. Try again.");
    await expect(summary).toHaveText("Brief only");
    await expect(button(octave, "Start with brief only")).toBeEnabled();
  });

  await test.step("in a small window, everything stays in reach", async () => {
    await octave.app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
      window!.setMinimumSize(1, 1);
      window!.setSize(420, 860);
    });
    await expect.poll(() => page.evaluate("innerWidth")).toBe(420);
    expect(await handoff.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await octave.screenshot("handoff-reminder-narrow");
  });

  await test.step("the keyboard starts at once, and only the brief goes along", async () => {
    await page.keyboard.press("ControlOrMeta+Enter");
    const implementing = await agents.claude("Implement the approved brief “Agent diagnostics” (Ready 1).");
    await implementing.message(1);
    const { scope } = await implementationOf(octave, "Agent diagnostics");
    expect(scope.markdown).toContain("Show the prices as in A1.");
    expect(scope.markdown).not.toContain("## Artifacts");
    expect(existsSync(join(implementing.folder, ".octave"))).toBe(false);
  });
  await octave.quit();
});

test("discussion activity survives reopening the app", async ({ lab, agents }) => {
  const app = createApp(lab);
  const octave = await open(lab, agents, "discussion-tools", app);
  await octave.message.fill("Check the search filters");
  await octave.message.press("ControlOrMeta+Enter");
  const agent = await agents.claude("Check the search filters");
  const prompt = await agent.message(1);
  agent.takes(prompt);
  agent.init();
  agent.usesTool("one", { name: "Bash", input: { command: "pnpm test search" } });
  agent.send({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "one", is_error: true, content: "Expected no matches for maple" }] } });
  agent.says("The search test failed for maple.");
  agent.result([prompt], 300);
  agent.idle();
  await expect(button(octave, "Activity · 1")).toBeVisible();
  await octave.quit();
  const again = await open(lab, agents, "discussion-tools", app);
  const trigger = button(again, "Activity · 1");
  await expect(trigger).toBeVisible();
  await again.page.screenshot({ path: "test-reports/screenshots/discussion-activity.png", animations: "disabled" });
  await trigger.click();
  await expect(again.page.locator(".turn-activity")).toContainText("pnpm test search");
  await again.page.screenshot({ path: "test-reports/screenshots/discussion-popover.png", animations: "disabled" });
  await again.quit();
});

test("completed turn activity loads on demand and survives the next turn", async ({ lab, agents }) => {
  const octave = await open(lab, agents, "turn-activity", createApp(lab));
  const { page } = octave;
  await openQuickFix(octave, "Check the search filters");
  await start(octave);
  const agent = await agents.claude("Check the search filters");
  const prompt = await agent.message(1);
  agent.takes(prompt);
  agent.init();
  for (const [index, command] of ["ls src", "cat src/search.ts", "pnpm test search", "pnpm test filters", "pnpm lint", "pnpm typecheck", "pnpm build", "git diff", "git status", "pnpm test"].entries()) {
    const id = String(index);
    agent.usesTool(id, { name: "Bash", input: { command } });
    agent.send({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: index === 2, content: index === 2 ? "Expected no matches for maple" : "Done" }] } });
  }
  agent.says("I checked the filters and found a failing search test.");
  agent.result([prompt], 300);
  agent.idle();
  const trigger = button(octave, "Activity · 10");
  const panel = page.locator(".turn-activity");
  const rows = panel.locator("li button");
  await expect(trigger).toBeVisible();
  await expect(rows).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await octave.screenshot("turn-closed");
  await trigger.click();
  await expect(rows).toHaveCount(10);
  await expect(rows.nth(2)).toContainText("Failed");
  await expect(panel.locator("pre")).toHaveCount(0);
  await page.mouse.move(10, 100);
  await octave.screenshot("turn-open");
  await rows.nth(2).click();
  await expect(panel.locator("pre")).toBeVisible();
  await octave.screenshot("turn-expanded");
  await expect(panel.locator("pre")).toContainText("Expected no matches for maple");
  // Closed and opened again before it has settled.
  await rows.nth(2).click();
  await rows.nth(2).click();
  await expect(panel.locator("pre")).toBeVisible();
  await rows.first().click();
  await expect(panel.locator("pre")).toHaveCount(2);
  await rows.first().click();
  await expect(panel.locator("pre")).toHaveCount(1);
  // The same for the whole list. What was open in it stays open.
  await trigger.evaluate((control) => { control.click(); control.click(); });
  await expect(rows).toHaveCount(10);
  await expect(panel.locator("pre")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(0);
  await octave.message.fill("Summarize the result.");
  await octave.message.press("ControlOrMeta+Enter");
  const next = await agents.claude("Summarize the result.");
  const followup = await next.message(1);
  next.takes(followup);
  next.init();
  next.says("One search test failed.");
  next.result([followup], 100);
  next.idle();
  await expect(button(octave, "Stop")).toBeHidden();
  await page.reload();
  await row(octave, "Check the search filters").dispatchEvent("click");
  await expect(page.locator(".turn-toggle")).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await trigger.click();
  await expect(rows).toHaveCount(10);
  await rows.nth(2).click();
  await expect(panel.locator("pre")).toContainText("Expected no matches for maple");
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(rows).toHaveCount(0);
  await octave.quit();
});

test("running program details follow a changing child until both processes end", async ({ lab, agents }) => {
  const root = createApp(lab);
  write(root, { ".sample-running-program": "" });
  git(root, "add", ".sample-running-program");
  git(root, "commit", "-qm", "Sample program");
  const octave = await open(lab, agents, "programs", root);
  await openQuickFix(octave, "Check the currency");
  await start(octave);
  const claude = await agents.claude((await workspace(octave)).implementations[0]!.scope.markdown);
  const first = await claude.message(1);
  claude.takes(first);
  claude.init();
  // Let the ownership monitor see the detached shell before its parent exits.
  await octave.page.waitForTimeout(2500);
  claude.says("Checked the currency.");
  claude.result([first], 100);
  claude.idle();
  const view = button(octave, "View 2 processes");
  await expect(view).toBeVisible({ timeout: 15000 });
  await octave.screenshot("program-warning");
  await view.click();
  const details = dialog(octave, "Running processes");
  const command = details.locator("code");
  await expect(command).toContainText("sleep 1");
  await expect(details.getByText("Shared working folder")).toBeVisible();
  await expect(details.getByText(/%$/)).toHaveCount(2);
  await expect(details.getByText(/ MB$/)).toHaveCount(2);
  await octave.screenshot("program-details");
  await details.getByText("Bash command").click();
  await expect(command).toBeHidden();
  await octave.screenshot("program-collapsed");
  await details.getByText("Shared working folder").click();
  await expect(details.locator(".process-folder")).toContainText(claude.folder);
  await details.getByRole("button", { name: "Close" }).click();
  await view.click();
  await expect(command).toBeVisible();
  const child = details.locator(".process-name").filter({ hasText: "sleep" }).locator("small");
  const pid = (await child.innerText()).split(" ·")[0]!;
  await octave.page.waitForTimeout(1100);
  await details.getByText("Check again").click();
  await expect(child).not.toContainText(pid);
  await expect(details.getByText(/Checked just now/)).toBeVisible();
  await octave.screenshot("program-refreshed");
  const end = details.getByRole("button", { name: "End both processes" });
  await expect(end).toHaveAttribute("aria-keyshortcuts", process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
  await end.press("ControlOrMeta+Enter");
  await expect(details).toBeHidden();
  await expect(octave.page.getByRole("region", { name: "Running program warning" })).toBeHidden();
  await octave.quit();
});

test("exact command approval survives a turn but expires on restart", async ({ lab, agents }) => {
  const profile = "command-approval";
  let octave = await open(lab, agents, profile, createApp(lab));
  await openQuickFix(octave, "Check totals");
  await chooseModel(dialog(octave, "Quick fix"), "Model", "Codex default");
  await start(octave);
  const command = "/bin/zsh -lc 'pnpm test'";
  for (const prompt of ["Check totals", "Check again", "After restart"]) {
    if (prompt !== "Check totals") {
      await octave.message.fill(prompt);
      await octave.message.press("ControlOrMeta+Enter");
    }
    const agent = await agents.codex(prompt);
    const input = await agent.started(1);
    agent.records(input);
    const ask = (id: string, text: string) => agent.asks(input.turnId, id, text);
    const answer = ask("test", command);
    if (prompt === "Check totals") await octave.permission.getByRole("button", { name: "Allow for session" }).click();
    if (prompt === "After restart") await octave.permission.getByRole("button", { name: "Deny" }).click();
    expect(await answer).toMatchObject({ decision: prompt === "After restart" ? "cancel" : "accept" });
    if (prompt === "Check again") {
      for (const [id, text] of [["changed", "pnpm test --watch"], ["compound", "pnpm test && pwd"]] as const) {
        const denied = ask(id, `/bin/zsh -lc '${text}'`);
        await octave.permission.getByRole("button", { name: "Deny" }).click();
        expect(await denied).toMatchObject({ decision: "cancel" });
      }
    }
    agent.says(input.turnId, "Finished.");
    agent.uses(input.turnId, 100);
    agent.completes(input.turnId);
    await expect(button(octave, "Stop")).toBeHidden();
    if (prompt === "Check again") {
      await octave.quit();
      octave = await lab.open(profile, { agents: agents.access });
      await row(octave, "Check totals").click();
    }
  }
  await octave.quit();
});
