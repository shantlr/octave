import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentSelection, OctaveBridge, Outcome } from "@octave/contracts";
import { emptyBrief } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository, git, write } from "../../packages/core/test/support/repository.ts";
import { expect as baseExpect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";
import { choose } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";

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

type Window = { octave: OctaveBridge };
const claudeCode: AgentSelection = { backendId: "claude-code", modelId: "haiku", thinkingId: null };
const id = fixtureIds.diagnostics;
const head = (root: string, ref = "HEAD") => git(root, "rev-parse", ref).trim();
const branches = (root: string) => git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n").filter((name) => !name.startsWith("octave/"));

const documents: [string, string, string, string[]][] = [
  ["editor", "Message editor", "Keep a draft while switching conversations.\n\n## Acceptance checks\n- [ ] Return to the conversation and find the unsent text intact.", []],
  ["suggestions", "AI suggestions", "Suggest edits to the current draft.\n\n## Acceptance checks\n- [ ] Request an edit and keep the original text available.", []],
  ["review", "Review suggestions", "Preview suggested edits before applying them.\n\n## Acceptance checks\n- [ ] Accept or reject the preview without losing the draft.", ["editor", "suggestions"]],
];
const outcomes = (count: number) => documents.slice(0, count).map(([id, title, document, requires]): Outcome => ({ id, title, document, requires, mockups: [] }));

/** A plan for a shop, open in the Brief pane. The agent has suggested the name of its branch. */
async function open(lab: Lab, agents: StandInAgents, count: number, branch = "feature/editor") {
  const root = createRepository(join(lab.root, "shop"), { "src/price.ts": "export const price = 1;\n" });
  git(root, "config", "user.name", "Person");
  git(root, "config", "user.email", "person@example.com");
  git(root, "branch", "feature/composer");
  const octave = await lab.open("feature-branch", { agents: agents.access });
  const { page, app } = octave;
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  if (await stop.isVisible()) await stop.click();
  await app.evaluate(({ dialog, BrowserWindow }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1700, 760);
  }, root);
  const saved = await page.evaluate(async ([projectId, id, agent, path, empty, plan]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.saveDefaultAgent(agent);
    await bridge.renameDiscussion(id, "Composer improvements");
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId, [path]);
    await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, { mode: "local", targetRef: "refs/heads/main", removesCheckout: false, method: "squash" });
    return bridge.saveBrief(id, { ...empty, plan });
  }, [fixtureIds.octave, id, claudeCode, root, emptyBrief, { branch, outcomes: outcomes(count) }] as const);
  expect(saved.status).toBe("accepted");
  await showPlan(octave);
  return { octave, root };
}

const pane = ({ page }: Instance) => page.getByRole("complementary", { name: "Brief", exact: true });
const inPane = (octave: Instance, name: string | RegExp) => pane(octave).getByRole("button", { name, exact: true });
const lane = (octave: Instance, title: string) => pane(octave).getByRole("complementary", { name: "Dependency lanes" }).getByRole("button", { name: new RegExp(title) });
const shortcut = (octave: Instance) => pane(octave).getByRole("complementary", { name: "Dependency lanes" }).getByRole("button", { name: "Plan destination", exact: true });
const place = (octave: Instance) => pane(octave).getByRole("note", { name: "Where this brief goes" });
const progress = (octave: Instance) => pane(octave).getByRole("group", { name: "Shared branch" });
const nameField = (octave: Instance) => pane(octave).getByRole("textbox", { name: /branch name/i });
const data = ({ page }: Instance) => page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());

async function showPlan(octave: Instance) {
  await octave.row("Octave", "Composer improvements").click();
  if (!(await pane(octave).isVisible())) await octave.page.locator(".conversation > header").getByRole("button", { name: "Brief", exact: true }).click();
  await paneSettled(octave.page);
}

/** The pane alone at the size of the mockups, 900 by 760. */
async function shot(octave: Instance, name: string) {
  mkdirSync("test-reports/screenshots", { recursive: true });
  await octave.page.mouse.move(700, 300);
  await pane(octave).screenshot({ path: `test-reports/screenshots/feature-${name}.png`, animations: "disabled" });
}

async function handoff(octave: Instance, title: string, look?: () => Promise<void>) {
  const { page } = octave;
  await showPlan(octave);
  await lane(octave, title).click();
  await inPane(octave, "Review handoff").click();
  const dialog = page.getByRole("dialog", { name: "Implement now" });
  await expect(dialog.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
  await look?.();
  await dialog.getByRole("button", { name: "Start", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** The agent commits one file. */
async function work(octave: Instance, agents: StandInAgents, title: string, file: string) {
  const words = documents.find((item) => item[1] === title)![2].split("\n")[0]!;
  const claude = await agents.claude((received) => received.includes(words));
  const message = await claude.message(1);
  claude.takes(message);
  claude.init();
  write(claude.folder, { [file]: "export const done = true;\n" });
  git(claude.folder, "add", "--all");
  git(claude.folder, "commit", "--quiet", "--message", title);
  claude.says("Done.");
  claude.result([message], 300);
  claude.idle();
  const { discussionId } = (await data(octave)).implementations.at(-1)!;
  await expect.poll(async () => (await data(octave)).runs.find((run) => run.discussionId === discussionId)?.status).toBe("completed");
  return discussionId;
}

/** The review of an implementation has its own tests. */
async function mergeWork({ page }: Instance, discussionId: string, message: string) {
  const token = () => page.evaluate(async (id) => {
    const answer = await (globalThis as unknown as Window).octave.completion.look(id);
    return answer.status === "found" && answer.look.status === "open" ? answer.look.preview.token : null;
  }, discussionId);
  await expect.poll(token).not.toBeNull();
  expect(await page.evaluate(([id, token, message]) => (globalThis as unknown as Window).octave.completion.merge(id, `merge-${id}`, token, false, message), [discussionId, (await token())!, message] as const)).toMatchObject({ status: "merged" });
}

test("a feature goes from a suggested name to main while its last brief stays a draft", async ({ lab, agents }) => {
  test.setTimeout(240_000);
  const { octave, root } = await open(lab, agents, 3);
  const { page } = octave;
  const start = head(root);
  const untouched = branches(root);

  await test.step("the person edits the suggested name, and Git hears nothing of it", async () => {
    await expect(pane(octave).getByRole("heading", { name: "Where should this work merge?" })).toBeVisible();
    await expect(nameField(octave)).toHaveValue("feature/editor");
    await expect(inPane(octave, "Save destination")).toBeEnabled();
    await expect(inPane(octave, "Review handoff")).toHaveCount(0);
    await expect(shortcut(octave)).toHaveAttribute("aria-pressed", "true");
    await expect(pane(octave).locator(".plan-row[aria-pressed=true]")).toHaveCount(0);
    await expect(pane(octave).getByRole("heading", { name: "Briefs · 3" })).toBeVisible();
    await shot(octave, "L1-new");
    await nameField(octave).fill("feature/composer");
    await expect(pane(octave)).toContainText("Already exists. Use existing or choose another name.");
    await expect(inPane(octave, "Save destination")).toBeDisabled();
    await shot(octave, "L1-taken");
    await nameField(octave).fill("feature//editor");
    await expect(pane(octave)).toContainText("Enter a valid branch name.");
    // What is not saved yet outlives a look at a brief.
    await lane(octave, "Message editor").click();
    await expect(place(octave)).toHaveText("Choose a branch for all three briefs.");
    await expect(inPane(octave, "Review handoff")).toHaveCount(0);
    await expect(shortcut(octave)).toHaveAttribute("aria-pressed", "false");
    await expect(pane(octave).locator("footer").getByRole("button", { name: "Plan destination" })).toHaveCount(0);
    await shot(octave, "L1-brief");
    const before = await data(octave);
    await shortcut(octave).press("Enter");
    await expect(nameField(octave)).toHaveValue("feature//editor");
    await expect(shortcut(octave)).toBeFocused();
    await lane(octave, "Message editor").click();
    await shortcut(octave).press("Space");
    await expect(nameField(octave)).toHaveValue("feature//editor");
    const after = await data(octave);
    expect([after.briefs[id], after.implementations]).toEqual([before.briefs[id], before.implementations]);
    await inPane(octave, "Use existing").click();
    await choose(pane(octave), "Shared branch", "feature/composer");
    await shot(octave, "L1-existing");
    await inPane(octave, "Save destination").click();
    await expect(place(octave)).toHaveText("First Handoff uses the existing branch feature/composer.");
    await shortcut(octave).click();
    await inPane(octave, "New branch").click();
    await nameField(octave).fill("feature/editor");
    await expect(inPane(octave, "Save destination")).toBeEnabled();
    await nameField(octave).press("ControlOrMeta+Enter");
    await expect(place(octave)).toHaveText("First Handoff creates feature/editor from main.");
    await expect(lane(octave, "Review suggestions")).toContainText("Waiting for 2");
    await shot(octave, "L1-saved");
    expect(branches(root)).toEqual(untouched);
  });

  await test.step("a cancelled Handoff leaves no branch, and the first real one creates it", async () => {
    await inPane(octave, "Review handoff").click();
    const dialog = page.getByRole("dialog", { name: "Implement now" });
    await expect(dialog).toContainText("This Handoff creates it from main");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(branches(root)).toEqual(untouched);
    await handoff(octave, "Message editor", async () => { await page.screenshot({ path: "test-reports/screenshots/feature-handoff.png", animations: "disabled" }); });
    await expect.poll(() => branches(root)).toEqual([...untouched.slice(0, 1), "feature/editor", ...untouched.slice(1)]);
    expect(head(root, "feature/editor")).toBe(start);
    await mergeWork(octave, await work(octave, agents, "Message editor", "src/editor.ts"), "Add the message editor");
    expect(head(root, "main")).toBe(start);
  });

  let running: string;
  await test.step("a second brief starts from what is merged there, and holds up the final merge", async () => {
    await handoff(octave, "AI suggestions");
    await expect.poll(async () => (await data(octave)).implementations.at(-1)!.base).toBe(head(root, "feature/editor"));
    running = await work(octave, agents, "AI suggestions", "src/suggest.ts");
    await showPlan(octave);
    await expect(lane(octave, "AI suggestions")).toHaveAttribute("aria-pressed", "true");
    await expect(lane(octave, "Message editor")).toContainText("Merged in feature branch");
    await expect(lane(octave, "Review suggestions")).toContainText("Waiting for 1");
    await expect(place(octave)).toHaveText("Implementation running in its own worktree.");
    await expect(progress(octave)).toContainText("feature/editor");
    await expect(progress(octave)).toContainText("1 of 3 merged");
    await expect(inPane(octave, "Merge into main")).toHaveCount(0);
    await expect(inPane(octave, "Plan destination")).toHaveCount(0);
    await shot(octave, "J1");
    await mergeWork(octave, running, "Add suggestions");
    await expect(progress(octave)).toContainText("2 of 3 merged");
    await expect(place(octave)).toHaveText("Merged into feature/editor.");
    await shot(octave, "M1");
  });

  const dialog = page.getByRole("dialog", { name: "Merge into main with 1 draft remaining?" });
  await test.step("the confirmation names the draft, and Cancel changes nothing", async () => {
    await inPane(octave, "Merge into main").click();
    await expect(dialog.getByRole("listitem")).toHaveText(["Review suggestionsDraft"]);
    await expect(dialog).toContainText("When you start work later, Handoff will use main.");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.screenshot({ path: "test-reports/screenshots/feature-M1-dialog.png", animations: "disabled" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(head(root, "main")).toBe(start);
    await expect(lane(octave, "Review suggestions")).toContainText("Ready for Handoff");
  });

  await test.step("a merge that is blocked says why, stays pending over a reload, and works afterwards", async () => {
    write(root, { "src/price.ts": "export const price = 2;\n" });
    await inPane(octave, "Merge into main").click();
    await dialog.getByRole("button", { name: "Merge into main" }).click();
    await expect(pane(octave).getByRole("alert")).toContainText("changes that are not committed");
    await expect(lane(octave, "Message editor")).toContainText("Merged in feature branch");
    await shot(octave, "M1-blocked");
    await page.reload();
    await showPlan(octave);
    await expect(pane(octave).getByRole("alert")).toContainText("Not merged into main.");
    git(root, "checkout", "--quiet", "--", "src/price.ts");
    await lane(octave, "AI suggestions").click();
    await inPane(octave, "Merge into main").click();
    await expect(dialog.getByRole("button", { name: "Merge into main" })).toBeEnabled();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(progress(octave)).toContainText("Merged into main");
    await expect(pane(octave).getByRole("alert")).toHaveCount(0);
    // The brief that was open stays open.
    await expect(lane(octave, "AI suggestions")).toHaveAttribute("aria-pressed", "true");
    await expect(place(octave)).toHaveText("Merged into main via feature/editor.");
    await expect(lane(octave, "Message editor")).toContainText("Merged into main");
    await expect(pane(octave)).toContainText("1 draft remains open.");
    await shot(octave, "M1-merged");
    expect(head(root, "main")).toBe(head(root, "feature/editor"));
  });

  await test.step("the draft can still be edited, and its Handoff starts from main", async () => {
    await lane(octave, "Review suggestions").click();
    await expect(place(octave)).toHaveText("Still a draft. Your next Handoff starts from main.");
    await inPane(octave, "Edit").click();
    const editor = pane(octave).getByRole("textbox", { name: "Edit brief" });
    await editor.fill(`${await editor.inputValue()}\n- [ ] Undo an accepted edit.`);
    await inPane(octave, "Save").click();
    await expect(pane(octave)).toContainText("Undo an accepted edit.");
    await shot(octave, "draft-after");
    await handoff(octave, "Review suggestions");
    await expect.poll(async () => (await data(octave)).implementations.length).toBe(3);
    expect((await data(octave)).implementations.at(-1)).toMatchObject({ baseRef: "refs/heads/main", targetRef: "refs/heads/main", base: head(root, "main") });
  });
  await octave.quit();
});

test("without drafts, the footer asks once more and merges", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const { octave, root } = await open(lab, agents, 1);
  await inPane(octave, "Save destination").click();
  await handoff(octave, "Message editor");
  await mergeWork(octave, await work(octave, agents, "Message editor", "src/editor.ts"), "Add the message editor");
  await showPlan(octave);
  await inPane(octave, "Merge into main").click();
  await expect(progress(octave)).toContainText("Merge feature/editor into local main?");
  await expect(progress(octave).getByRole("button", { name: "Cancel" })).toBeFocused();
  await shot(octave, "confirm");
  await progress(octave).getByRole("button", { name: "Cancel" }).click();
  await expect(progress(octave)).toContainText("1 of 1 merged");
  await inPane(octave, "Merge into main").click();
  await inPane(octave, "Confirm merge").press("ControlOrMeta+Enter");
  await expect(pane(octave)).toContainText("All briefs are in main.");
  expect(head(root, "main")).toBe(head(root, "feature/editor"));
  await octave.quit();
});
