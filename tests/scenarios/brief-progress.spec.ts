import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type AgentSelection, type OctaveBridge, type Outcome } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository, git, write } from "../../packages/core/test/support/repository.ts";
import { mergeWork } from "../support/implementers.ts";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";
import { StandInAgents } from "../support/stand-ins.ts";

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
const title = "Editor shortcuts";
const data = ({ page }: Instance) => page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
/** The discussion. Its implementation has the same name, and follows it. */
const row = (octave: Instance) => octave.row("Octave", title).first();
const count = (octave: Instance) => row(octave).locator(".brief-count");
const pane = ({ page }: Instance) => page.getByRole("complementary", { name: "Brief", exact: true });
const inPane = (octave: Instance, name: string | RegExp) => pane(octave).getByRole("button", { name, exact: true });
const expander = (octave: Instance) => row(octave).locator("..").locator(".session-toggle");
/** The implementation has the name of its brief. */
const work = ({ page }: Instance) => page.locator(".sessions:not([inert]) .discussion");

async function expectCount(octave: Instance, done: number, total: number) {
  await expect(count(octave)).toHaveText(`${done}/${total}`);
  await expect(count(octave)).toHaveAccessibleName(`${done} of ${total} ${total === 1 ? "brief" : "briefs"} done`);
  if (await pane(octave).isVisible()) await expect(pane(octave).getByRole("heading", { name: /^Briefs/ })).toHaveText(`Briefs · ${done}/${total}`);
}

async function shot({ page }: Instance, name: string) {
  mkdirSync("test-reports/screenshots", { recursive: true });
  await page.mouse.move(700, 300);
  await page.screenshot({ path: `test-reports/screenshots/progress-${name}.png`, animations: "disabled", scale: "css" });
}

/** Finished work also folds by itself, a moment after its merge. */
async function fold(octave: Instance, isFolded: boolean) {
  await expect(async () => {
    if ((await expander(octave).getAttribute("aria-expanded") === "true") === isFolded) await expander(octave).click();
    await expect(work(octave)).toHaveCount(isFolded ? 0 : 1, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
}

async function close(octave: Instance) {
  await work(octave).hover();
  await work(octave).locator("..").locator(".session-more").click();
  await octave.page.keyboard.press("c");
  await expect(octave.page.locator(".closed-row button")).toBeFocused();
}

test("the count of briefs stays from the first draft until after the last session is closed", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const root = createRepository(join(lab.root, "shop"), { "src/price.ts": "export const price = 1;\n" });
  const open = async () => {
    const octave = await lab.open("brief-progress", { agents: agents.access });
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1360, 800));
    return octave;
  };
  let octave = await open();
  const { page } = octave;
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  if (await stop.isVisible()) await stop.click();
  await octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, root);
  await page.evaluate(async ([projectId, id, agent, path, title]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.saveDefaultAgent(agent);
    await bridge.renameDiscussion(id, title);
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(projectId, [path]);
    await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, { mode: "local", targetRef: "refs/heads/main", removesCheckout: false, method: "squash" });
  }, [fixtureIds.octave, id, claudeCode, root, title] as const);
  await row(octave).click();

  await test.step("without a brief, there is no count", async () => {
    await expect(count(octave)).toHaveCount(0);
    await page.locator(".conversation > header").getByRole("button", { name: "Brief", exact: true }).click();
    await paneSettled(page);
    await expect(pane(octave)).toContainText("No brief yet");
    await shot(octave, "none");
  });

  await test.step("the first brief has the list beside it, and counts at once", async () => {
    await inPane(octave, "Edit").click();
    await pane(octave).getByRole("textbox", { name: "Edit brief" }).fill("Save a draft with one key.\n\n## Acceptance checks\n- The key works in the message field.");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(pane(octave).locator(".plan-row")).toHaveCount(1);
    await expect(pane(octave).locator(".plan-page")).toContainText("Save a draft with one key.");
    await expectCount(octave, 0, 1);
    await shot(octave, "first-draft");
  });
  const { outcomes } = (await data(octave)).briefs[id]!.plan!;

  await test.step("an approval and a running implementation change nothing", async () => {
    await inPane(octave, "Review handoff").click();
    await expectCount(octave, 0, 1);
    const dialog = page.getByRole("dialog", { name: "Handoff", exact: true });
    await dialog.getByRole("button", { name: "Approve & start", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expectCount(octave, 0, 1);
    await expect(work(octave)).toHaveCount(1);
    await shot(octave, "working");
  });

  const claude = await agents.claude((received) => received.includes("Save a draft with one key."));
  const message = await claude.message(1);
  claude.takes(message);
  claude.init();
  write(claude.folder, { "src/keys.ts": "export const save = true;\n" });
  git(claude.folder, "add", "--all");
  git(claude.folder, "commit", "--quiet", "--message", "Add the key");
  claude.says("Done.");
  claude.result([message], 300);
  claude.idle();
  const { discussionId } = (await data(octave)).implementations[0]!;
  await expect.poll(async () => (await data(octave)).runs.find((run) => run.discussionId === discussionId)?.status).toBe("completed");

  await test.step("the merge completes it, folded as well as unfolded", async () => {
    await expectCount(octave, 0, 1);
    await mergeWork(octave, discussionId, "Add the key");
    await expectCount(octave, 1, 1);
    await row(octave).click();
    await fold(octave, true);
    await expectCount(octave, 1, 1);
    await shot(octave, "folded");
    await fold(octave, false);
    await expectCount(octave, 1, 1);
    await shot(octave, "merged");
    await expect(work(octave)).toHaveCount(1);
  });

  await test.step("closing the last session, and undoing it, leave the count alone", async () => {
    await close(octave);
    await expectCount(octave, 1, 1);
    await shot(octave, "closing");
    await page.locator(".closed-row button").click();
    await expect(work(octave)).toHaveCount(1);
    await expectCount(octave, 1, 1);
    await close(octave);
    await page.mouse.move(700, 300);
    await octave.message.focus();
    await expect(page.locator(".closed-row")).toHaveCount(0, { timeout: 10_000 });
    await expect(expander(octave)).toHaveCount(0);
    await expectCount(octave, 1, 1);
    await shot(octave, "closed");
  });

  await test.step("the next brief extends the list, and the first one keeps its identity", async () => {
    const saved = (await data(octave)).briefs[id]!;
    const next: Outcome = { id: "brief-2", title: "Restore a draft", document: "Bring a draft back with one key.", requires: [], mockups: [] };
    saved.plan!.outcomes.push(next);
    expect((await page.evaluate(([id, brief]) => (globalThis as unknown as Window).octave.saveBrief(id, brief), [id, saved] as const)).status).toBe("accepted");
    await expectCount(octave, 1, 2);
    expect((await data(octave)).briefs[id]!.plan!.outcomes[0]).toEqual(outcomes[0]);
    await expect(pane(octave).locator(".plan-row")).toHaveCount(2);
    await shot(octave, "second");
  });

  await test.step("it is there after a reload, a restart, and when the discussion is not open", async () => {
    await page.reload();
    await expectCount(octave, 1, 2);
    await octave.quit();
    octave = await open();
    await octave.row("OES", "Passenger types").click();
    await expectCount(octave, 1, 2);
    await octave.page.reload();
    await expectCount(octave, 1, 2);
    // The sidebar has the count without the briefs themselves.
    const light = await octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace({ opened: [], ideas: [], drafts: [] }));
    expect(light.briefs[id]).toBeUndefined();
    expect(light.outlines?.[id]?.outcomes).toHaveLength(2);
  });

  await test.step("reopening the implementation counts it once", async () => {
    await octave.page.evaluate((discussionId) => (globalThis as unknown as Window).octave.reopenDiscussion(discussionId), discussionId);
    await expect(expander(octave)).toHaveCount(1);
    await expectCount(octave, 1, 2);
  });
  await octave.quit();
});
