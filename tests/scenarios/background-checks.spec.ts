import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test as base, type Instance } from "../support/lab.ts";
import { field, modelPicker } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";

/** The real adapters above agents that the test plays. Each program that Octave starts for an agent is counted. */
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
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const states = async (octave: Instance) => (await workspace(octave)).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status);
const checks = (octave: Instance) => octave.diagnostics().filter(({ name }) => name === "adapter.checked").map(({ backendId }) => String(backendId)).toSorted();
const both = ["claude-code", "codex"];

test("dialogs reuse a check that found both agents, Check again does not, and a missing agent is looked for again", async ({ lab, agents }) => {
  const octave = await lab.open("reuse", { agents: agents.access });
  const { page } = octave;
  const newDiscussion = async () => {
    await page.keyboard.press("ControlOrMeta+n");
    await field(page, "Model").click();
    await expect(modelPicker(page, "Model").getByRole("group", { name: "Codex" })).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+n");
    await expect(page.locator("dialog")).toHaveCount(0);
  };
  await octave.row("Octave", "Agent diagnostics").click();
  await newDiscussion();
  await expect.poll(() => checks(octave), { timeout: 15_000 }).toEqual(both);

  const { refreshes } = await octave.controlAgent({ type: "stats" });
  await newDiscussion();
  await page.getByRole("button", { name: "Agent for this discussion" }).click();
  await field(page, "Agent").click();
  await expect(page.getByRole("listbox", { name: "Agent", exact: true }).getByRole("option", { name: "Claude Code" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("switch", { name: "Use Codex" })).toBeChecked();
  expect((await octave.controlAgent({ type: "stats" })).refreshes).toBe(refreshes);

  agents.signedOut.add("codex");
  await settings.getByRole("button", { name: "Check again" }).click();
  await expect(settings.getByRole("status")).toHaveText("Checked just now. Codex is no longer ready.");
  expect(checks(octave)).toEqual([...both, ...both].toSorted());
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);

  agents.signedOut.clear();
  await newDiscussion();
  await expect.poll(() => checks(octave)).toEqual([...both, ...both, "codex"].toSorted());
  expect(await states(octave)).toEqual(["available", "available"]);
  await octave.quit();
});

test("the numbers that a message brings from its own process make the next usage check of Codex unnecessary", async ({ lab, agents }) => {
  const first = await lab.open("numbers", { agents: agents.access });
  await first.page.evaluate(() => (globalThis as unknown as Window).octave.refreshCatalog());
  await first.page.evaluate((id) => (globalThis as unknown as Window).octave.chooseAgent(id, { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" }), fixtureIds.diagnostics);
  const saved = async (octave: Instance) => (await workspace(octave)).quotas.find(({ backendId }) => backendId === "codex")?.snapshot?.receivedAt ?? 0;
  await expect.poll(() => saved(first), { timeout: 15_000 }).toBeGreaterThan(0);
  await first.quit();

  // The next check of Codex falls due a moment after this start.
  const dueIn = 15_000;
  const database = new DatabaseSync(join(first.launch.profile.root, "data", "octave.db"));
  database.prepare("UPDATE agent_quota SET content = json_set(content, '$.snapshot.receivedAt', ?) WHERE backend_id = 'codex'").run(Date.now() - 3 * 60_000 + dueIn);
  database.close();
  const due = Date.now() + dueIn;
  const programs = agents.codexes.length;
  const octave = await lab.open("numbers", { agents: agents.access });
  await octave.row("Octave", "Agent diagnostics").click();
  await octave.message.fill("Read the page");
  await octave.message.press("ControlOrMeta+Enter");
  const codex = await agents.codex("Read the page");
  const turn = await codex.started(1);
  await expect.poll(() => saved(octave)).toBeGreaterThan(due - dueIn);
  await octave.page.waitForTimeout(Math.max(0, due - Date.now()) + 2000);
  // Only the message itself.
  expect(agents.codexes).toHaveLength(programs + 1);
  codex.records(turn);
  codex.says(turn.turnId, "It is a page.");
  codex.completes(turn.turnId);
  await expect(octave.reply.last()).toHaveText("It is a page.");
  await octave.quit();
});
