import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { StandInAgents, withoutNote } from "../support/stand-ins.ts";

/** The real adapters above agents that the test plays, with a short limit for the account status. The pauses between the tries are real. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    agents.access.accountLimit = 2500;
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});

type Window = { octave: OctaveBridge };
interface Player {
  name: string;
  backendId: "codex" | "claude-code";
  selection: AgentSelection;
}
const codex: Player = { name: "Codex", backendId: "codex", selection: { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" } };
const claude: Player = { name: "Claude Code", backendId: "claude-code", selection: { backendId: "claude-code", modelId: "haiku", thinkingId: null } };
const discussionId = fixtureIds.diagnostics;

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const lastRun = async (octave: Instance) => (await workspace(octave)).runs.filter((run) => run.discussionId === discussionId).at(-1);
const button = (octave: Instance, name: string) => octave.page.getByRole("button", { name, exact: true });
const slow = (octave: Instance, { name }: Player) => octave.page.getByText(`${name} is slow to respond. Trying again…`, { exact: true });
const failed = (octave: Instance, { name }: Player) => octave.page.getByText(`${name} did not confirm your account in time. Nothing was sent.`);
const named = (octave: Instance, name: string) => octave.diagnostics().filter((event) => event.name === name);
const checks = (octave: Instance) => named(octave, "account.check-failed").filter(({ during }) => during === "run");
const received = ({ claudes, codexes }: StandInAgents) => [...claudes.flatMap((agent) => agent.received), ...codexes.flatMap(({ starts, steers }) => [...starts, ...steers])].map(({ text }) => withoutNote(text));

async function open(lab: Lab, agents: StandInAgents, { selection }: Player) {
  const octave = await lab.open("account", { agents: agents.access });
  if (await button(octave, "Stop").isVisible()) await button(octave, "Stop").click();
  await octave.page.evaluate(async ([id, agent]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(id, agent);
    await bridge.saveDraft(id, "");
  }, [discussionId, selection] as const);
  await expect.poll(async () => (await workspace(octave)).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status), { timeout: 15_000 }).toEqual(["available", "available"]);
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").dispatchEvent("click");
  return octave;
}

async function write(octave: Instance, text: string) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.message).toHaveValue("");
}

async function reply(agents: StandInAgents, { backendId }: Player, to: string, words: string, whileWorking = async () => {}) {
  if (backendId === "codex") {
    const agent = await agents.codex(to);
    const first = await agent.started(1);
    agent.records(first);
    await whileWorking();
    agent.says(first.turnId, words);
    agent.completes(first.turnId);
  } else {
    const agent = await agents.claude(to);
    const first = await agent.message(1);
    agent.takes(first);
    agent.init();
    await whileWorking();
    agent.says(words);
    agent.result([first], 100);
    agent.idle();
  }
}

for (const player of [codex, claude]) {
  test(`${player.name}: a message goes out once after an agent that did not confirm its account, with what was written meanwhile`, async ({ lab, agents }) => {
    const octave = await open(lab, agents, player);
    agents.silent.add(player.backendId);
    await write(octave, "Read the page");
    await write(octave, "Only the title");
    await expect(slow(octave, player)).toBeVisible({ timeout: 15_000 });
    await octave.screenshot(`account-${player.backendId}-1-trying-again`);
    await expect(button(octave, "Stop")).toBeVisible();
    agents.silent.clear();
    await expect(slow(octave, player)).toHaveCount(0, { timeout: 20_000 });
    // Written before the first agent failed, and it reaches the one that works.
    await reply(agents, player, "Read the page", "It is a page.", () => expect.poll(() => received(agents).filter((text) => text.endsWith("Only the title")).length, { timeout: 15_000 }).toBe(1));
    await expect(octave.reply.filter({ hasText: "It is a page." })).toHaveCount(1);
    expect(received(agents).filter((text) => text.endsWith("Read the page"))).toHaveLength(1);
    expect(checks(octave).length).toBeGreaterThan(0);
    checks(octave).forEach((check, index) => expect(check).toMatchObject({ reason: "account-no-status", attempt: index + 1, backendId: player.backendId, reach: "reached", reachMs: expect.any(Number), adapterMs: expect.any(Number), requestMs: expect.any(Number) }));
    await octave.quit();
  });
}

test("after two more tries, the run ends and says so, and nothing goes on", async ({ lab, agents }) => {
  const octave = await open(lab, agents, codex);
  agents.silent.add("codex");
  await write(octave, "Read the page");
  await expect(slow(octave, codex)).toBeVisible({ timeout: 15_000 });
  await expect(failed(octave, codex)).toBeVisible({ timeout: 45_000 });
  await expect(button(octave, "Send again")).toBeVisible();
  await octave.screenshot("account-codex-2-failed");
  expect(await lastRun(octave)).toMatchObject({ status: "failed", failure: "billing-unclear", accountProblem: "account-no-status" });

  const records = checks(octave);
  expect(records.map(({ attempt, reason, reach }) => [attempt, reason, reach])).toEqual([1, 2, 3].map((attempt) => [attempt, "account-no-status", "reached"]));
  for (const { durationMs } of records) expect(durationMs).toBeGreaterThanOrEqual(2400);
  const [, second, third] = named(octave, "runner.start").map(({ at }) => Date.parse(at));
  const [first, next] = records.map(({ at }) => Date.parse(at));
  expect(second! - first!).toBeLessThan(5000);
  expect(third! - next!).toBeGreaterThanOrEqual(4900);

  const programs = agents.codexes.length;
  await octave.page.waitForTimeout(6000);
  expect(agents.codexes).toHaveLength(programs);
  expect(named(octave, "runner.start")).toHaveLength(3);
  expect(received(agents)).toEqual([]);

  agents.silent.clear();
  await button(octave, "Send again").click();
  await reply(agents, codex, "Read the page", "It is a page.");
  await expect(octave.reply.last()).toHaveText("It is a page.");
  expect(received(agents)).toHaveLength(1);
  await octave.quit();
});

test("Stop ends the tries, and nothing is sent", async ({ lab, agents }) => {
  const octave = await open(lab, agents, codex);
  agents.silent.add("codex");
  await write(octave, "Read the page");
  await expect(slow(octave, codex)).toBeVisible({ timeout: 15_000 });
  await button(octave, "Stop").click();
  await expect.poll(async () => (await lastRun(octave))?.status, { timeout: 15_000 }).toBe("cancelled");
  agents.silent.clear();
  const starts = named(octave, "runner.start").length;
  await octave.page.waitForTimeout(7000);
  expect(named(octave, "runner.start")).toHaveLength(starts);
  expect(received(agents)).toEqual([]);
  await octave.quit();
});

test("a key and a missing login are refused at once, and Settings logs the same causes", async ({ lab, agents }) => {
  const octave = await open(lab, agents, codex);
  agents.withKey.add("codex");
  await write(octave, "Read the page");
  await expect(octave.page.getByText("Octave could not tell how this would be billed, so nothing was sent.")).toBeVisible({ timeout: 15_000 });
  expect(checks(octave)).toMatchObject([{ reason: "account-not-subscription", attempt: 1 }]);
  expect(named(octave, "runner.start")).toHaveLength(1);
  expect(received(agents)).toEqual([]);
  expect(await lastRun(octave)).toMatchObject({ status: "failed", accountProblem: "account-not-subscription" });

  agents.withKey.clear();
  agents.signedOut.add("codex");
  await write(octave, "Read it now");
  await expect(octave.page.getByText("The agent is signed out.")).toBeVisible({ timeout: 15_000 });
  expect(checks(octave).at(-1)).toMatchObject({ reason: "account-signed-out", attempt: 1, reach: "reached" });
  expect(named(octave, "runner.start")).toHaveLength(2);
  expect(received(agents)).toEqual([]);

  agents.silent.add("claude-code");
  await octave.page.keyboard.press("ControlOrMeta+,");
  await octave.page.getByRole("button", { name: "Agents", exact: true }).click();
  await octave.page.getByRole("button", { name: "Check again" }).click();
  const catalog = () => named(octave, "account.check-failed").filter(({ during }) => during === "catalog").map(({ backendId, reason }) => `${backendId} ${reason}`);
  await expect.poll(catalog, { timeout: 20_000 }).toEqual(expect.arrayContaining(["codex account-signed-out", "claude-code account-no-status"]));
  expect(JSON.stringify(octave.diagnostics())).not.toMatch(/someone@example\.com|ANTHROPIC_API_KEY|Read the page|Read it now/);
  await octave.quit();
});
