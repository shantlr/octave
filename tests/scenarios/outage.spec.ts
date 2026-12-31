import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentSelection, OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { FakeClaude } from "../../packages/agent-acp/test/steering/fake-claude.ts";
import type { FakeCodex } from "../../packages/agent-acp/test/steering/fake-codex.ts";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { isAlive, processTree } from "../support/processes.ts";
import { StandInAgents, withoutNote } from "../support/stand-ins.ts";

/** The real adapters above agents that the test plays. A file in the test folder takes the provider of one agent away. */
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
const codexAgent: AgentSelection = { backendId: "codex", modelId: "gpt-6-luna", thinkingId: "low" };
const discussionId = fixtureIds.diagnostics;

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const lastRun = async (octave: Instance, id: string = discussionId) => (await workspace(octave)).runs.filter((run) => run.discussionId === id).at(-1);
const button = (octave: Instance, name: string) => octave.page.getByRole("button", { name, exact: true });
const outage = (octave: Instance) => octave.page.locator(".status.outage");
const paused = (octave: Instance) => octave.page.locator(".status.interrupted").last();
const queued = (octave: Instance) => octave.page.getByRole("group", { name: "Queued message" });
const uncertain = (octave: Instance) => octave.page.getByRole("region", { name: "Message with unknown delivery" });
/** How often a program was started for an agent. */
const starts = (octave: Instance) => octave.diagnostics().filter(({ name }) => name === "runner.start").length;
const isContinuation = (text: string) => text.includes("Your last turn ended early");
/** Long enough for the runner to look several times. */
const aWhile = (octave: Instance) => octave.page.waitForTimeout(1500);

async function open(lab: Lab, agents: StandInAgents, selection: AgentSelection) {
  const octave = await lab.open("outage", { agents: agents.access });
  if (await button(octave, "Stop").isVisible()) await button(octave, "Stop").click();
  await octave.page.evaluate(async ([id, agent]) => {
    const { octave: bridge } = globalThis as unknown as Window;
    await bridge.refreshCatalog();
    await bridge.chooseAgent(id, agent);
    await bridge.saveDraft(id, "");
  }, [discussionId, selection] as const);
  await expect.poll(async () => (await workspace(octave)).catalog.backends.filter(({ kind }) => kind === "live").map(({ availability }) => availability.status), { timeout: 15_000 }).toEqual(["available", "available"]);
  await octave.page.reload();
  await show(octave);
  return octave;
}

/** The menu of a row covers its middle while the pointer is above it. */
const show = (octave: Instance, project = "Octave", title = "Agent diagnostics") => octave.row(project, title).dispatchEvent("click");

async function reopen(lab: Lab, agents: StandInAgents, octave: Instance) {
  await octave.app.close();
  const again = await lab.open("outage", { agents: agents.access });
  await show(again);
  return again;
}

async function write(octave: Instance, text: string) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.message).toHaveValue("");
}

/** The same steps for both agents, in the frames of each. */
interface Player {
  name: string;
  selection: AgentSelection;
  backendId: "claude-code" | "codex";
  /** The agent that got this message, which begins its answer. */
  begin(agents: StandInAgents, text: string | ((received: string) => boolean)): Promise<Turn>;
  /** Everything that reached any agent. */
  received(agents: StandInAgents): string[];
}

interface Turn {
  text: string;
  resumed: string | undefined;
  says(text: string): void;
  runs(id: string, command: string): void;
  ends(id: string, command: string): void;
  completes(): void;
  /** The provider went away for longer than the agent tries by itself. */
  givesUp(): void;
  reachesLimit(): void;
  crash(): void;
}

const claude: Player = {
  name: "Claude Code",
  selection: claudeCode,
  backendId: "claude-code",
  async begin(agents, text) {
    const agent = await agents.claude(text);
    const first = await agent.message(1);
    agent.takes(first);
    agent.init();
    return {
      text: first.text,
      resumed: agent.resumed,
      says: (words) => agent.says(words),
      runs: (id, command) => agent.usesTool(id, { name: "Bash", input: { command } }),
      ends: (id) => agent.toolEnds(id),
      completes: () => { agent.result([first], 100); agent.idle(); },
      givesUp: () => agent.losesConnection([first]),
      reachesLimit: () => {
        agent.limits({ five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: "rejected" } });
        agent.send({ type: "assistant", parent_tool_use_id: null, error: "rate_limit", isApiErrorMessage: true, message: { id: "limit", type: "message", role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "You've hit your limit" }], stop_reason: "stop_sequence", usage: {} } });
        agent.result([first], 0, { is_error: true, result: "You've hit your limit", terminal_reason: "api_error" });
        agent.idle();
      },
      crash: () => agent.crash(),
    };
  },
  received: ({ claudes }) => claudes.flatMap(({ received }: FakeClaude) => received.map(({ text }) => withoutNote(text))),
};

const codex: Player = {
  name: "Codex",
  selection: codexAgent,
  backendId: "codex",
  async begin(agents, text) {
    const agent = await agents.codex(text);
    const first = await agent.started(1);
    const { turnId } = first;
    agent.records(first);
    return {
      text: first.text,
      resumed: agent.resumed,
      says: (words) => agent.says(turnId, words),
      runs: (id, command) => agent.runsCommand(turnId, id, command),
      ends: (id, command) => agent.commandEnds(turnId, id, command),
      completes: () => agent.completes(turnId),
      givesUp: () => agent.fails(turnId, { responseStreamDisconnected: { httpStatusCode: null } }, "stream disconnected before completion"),
      reachesLimit: () => agent.fails(turnId, "usageLimitExceeded", "You've hit your usage limit."),
      crash: () => agent.crash(),
    };
  },
  received: ({ codexes }) => codexes.flatMap(({ starts: turns, steers }: FakeCodex) => [...turns, ...steers].map(({ text }) => withoutNote(text))),
};

/** Runs with one agent where a test of the adapters or the core already has the other. */
function playedBy(players: Player[], title: string, play: (lab: Lab, agents: StandInAgents, player: Player) => Promise<void>) {
  for (const player of players) test(`${player.name}: ${title}`, ({ lab, agents }) => play(lab, agents, player));
}

// The queue is the same for every agent, and nobody has started one yet.
playedBy([claude], "messages written offline wait on disk and arrive in order, without the cancelled one and the draft", async (lab, agents, player) => {
  let octave = await open(lab, agents, player.selection);
  agents.goOffline(player.backendId);
  await write(octave, "Message one");
  await expect(outage(octave)).toContainText("Waiting for a connection");
  await write(octave, "Message two");
  await write(octave, "Message three");
  await octave.message.fill("Message four");
  await expect(queued(octave)).toHaveCount(2);
  await expect(octave.page.locator(".composer .actions > [role=status]")).toHaveText("Goes into the queue");
  await octave.screenshot(`outage-${player.backendId}-1-queued`);
  await queued(octave).filter({ hasText: "Message two" }).getByRole("button", { name: "Cancel message" }).click();
  await expect(queued(octave)).toHaveCount(1);

  octave = await reopen(lab, agents, octave);
  await expect(outage(octave)).toContainText("Waiting for a connection");
  await expect(octave.page.getByText("Message one", { exact: true })).toBeVisible();
  await expect(queued(octave)).toContainText(["Message three"]);
  await expect(octave.message).toHaveValue("Message four");
  expect(player.received(agents)).toEqual([]);
  expect(starts(octave)).toBe(0);

  agents.goOnline(player.backendId);
  const one = await player.begin(agents, "Message one");
  await expect(outage(octave)).toHaveCount(0);
  one.says("Answer one.");
  await aWhile(octave);
  expect(player.received(agents)).toHaveLength(1);
  one.completes();
  const three = await player.begin(agents, "Message three");
  three.says("Answer three.");
  three.completes();
  await expect(octave.reply.last()).toHaveText("Answer three.");
  await expect(queued(octave)).toHaveCount(0);
  await aWhile(octave);
  expect(player.received(agents)).toHaveLength(2);
  expect(player.received(agents).join()).not.toMatch(/Message (two|four)/);
  await expect(octave.message).toHaveValue("Message four");
  await octave.quit();
});

// `steering.spec.ts` and `claude-session.test.ts` lose Claude Code in the same moment.
playedBy([codex], "a follow-up with an unknown delivery holds what comes after it until the person decides", async (lab, agents, player) => {
  const octave = await open(lab, agents, player.selection);
  await write(octave, "Read the page");
  const turn = await player.begin(agents, "Read the page");
  turn.says("Reading.");
  await expect(octave.reply.last()).toHaveText("Reading.");
  if (player === codex) (await agents.codex("Read the page")).onSteer = () => {};
  await write(octave, "Only the title");
  await expect.poll(() => player.received(agents).length).toBe(2);
  agents.goOffline(player.backendId);
  turn.crash();
  await expect(uncertain(octave)).toContainText("Only the title");
  await expect(outage(octave)).toContainText("Connection lost");
  await write(octave, "Then the footer");
  await expect(queued(octave)).toContainText("Waits for your decision about the message above");
  await octave.screenshot(`outage-${player.backendId}-2-uncertain`);

  agents.goOnline(player.backendId);
  const next = await player.begin(agents, isContinuation);
  expect(next.text).not.toContain("Only the title");
  next.says("The page is read.");
  next.completes();
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("completed");
  await aWhile(octave);
  expect(player.received(agents)).toHaveLength(3);
  await uncertain(octave).getByRole("button", { name: "Discard" }).click();
  const footer = await player.begin(agents, "Then the footer");
  footer.completes();
  await expect(queued(octave)).toHaveCount(0);
  expect(player.received(agents)).toHaveLength(4);
  await octave.quit();
});

// Codex is the other agent here. How each one waits for its provider is in `outage.test.ts`.
playedBy([claude], "a provider that is away stops only its own run, and the same turn goes on afterwards", async (lab, agents, player) => {
  let octave = await open(lab, agents, player.selection);
  const other = player === claude ? codex : claude;
  await octave.page.evaluate(([id, agent]) => (globalThis as unknown as Window).octave.chooseAgent(id, agent), [fixtureIds.checkout, other.selection] as const);
  await write(octave, "Read the log");
  const turn = await player.begin(agents, "Read the log");
  turn.says("I read the first half.");
  await expect(octave.reply.last()).toHaveText("I read the first half.");
  await show(octave, "OES", "Passenger types");
  await write(octave, "Which fares?");
  const unrelated = await other.begin(agents, "Which fares?");

  agents.goOffline(player.backendId);
  if (player === codex) {
    const agent = await agents.codex("Read the log");
    agent.reconnects("turn-1");
  }
  await expect(octave.row("Octave", "Agent diagnostics")).toContainText("Offline");
  unrelated.says("All of them.");
  unrelated.completes();
  await expect(octave.reply.last()).toHaveText("All of them.");
  await expect(outage(octave)).toHaveCount(0);
  await expect.poll(async () => (await lastRun(octave, fixtureIds.checkout))?.status).toBe("completed");
  await octave.screenshot(`outage-${player.backendId}-3-other-run`);

  // The night passes, and the person looks in between.
  octave = await reopen(lab, agents, octave);
  await expect(outage(octave)).toContainText("Connection lost");
  await expect(octave.reply.last()).toHaveText("I read the first half.");
  await octave.screenshot(`outage-${player.backendId}-4-lost`);
  await aWhile(octave);
  expect(starts(octave)).toBe(2);

  agents.goOnline(player.backendId);
  turn.says("I read the second half.");
  await expect(outage(octave)).toHaveCount(0);
  turn.completes();
  await expect(octave.reply.last()).toHaveText("I read the second half.");
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("completed");
  expect(player.received(agents)).toHaveLength(1);
  expect(starts(octave)).toBe(2);
  await octave.quit();
});

// Both, because each one resumes and names what it did in its own way, and no smaller test puts that together.
playedBy([claude, codex], "an agent that gave up offline is continued after a restart, without repeating what it finished", async (lab, agents, player) => {
  let octave = await open(lab, agents, player.selection);
  await write(octave, "Fix the price and test it");
  const turn = await player.begin(agents, "Fix the price and test it");
  turn.says("I fix the price.");
  turn.runs("edit", "git commit -m price");
  turn.ends("edit", "git commit -m price");
  turn.runs("test", "pnpm test");
  await expect(octave.reply.last()).toHaveText("I fix the price.");
  const run = (await lastRun(octave))!;
  agents.goOffline(player.backendId);
  if (player === claude) turn.givesUp();
  else turn.crash();
  await expect(outage(octave)).toContainText("Connection lost");
  octave = await reopen(lab, agents, octave);
  await expect(outage(octave)).toContainText("Connection lost");
  await expect(octave.reply.last()).toContainText("I fix the price.");
  await aWhile(octave);
  // Nobody works meanwhile, so nothing can loop.
  expect(starts(octave)).toBe(1);
  expect(player.received(agents)).toHaveLength(1);

  agents.goOnline(player.backendId);
  const next = await player.begin(agents, isContinuation);
  expect(next.resumed).toBeTruthy();
  expect(next.text).toMatch(/Do not repeat them: \[.*git commit -m price/);
  expect(next.text).toMatch(/cut off.*\[.*pnpm test/);
  await expect(outage(octave)).toHaveCount(0);
  next.runs("again", "pnpm test");
  next.ends("again", "pnpm test");
  next.says("The test passes.");
  next.completes();
  await expect(octave.reply.last()).toHaveText("The test passes.");
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("completed");
  // It is one reply to one message.
  expect((await lastRun(octave))!.id).toBe(run.id);
  expect((await workspace(octave)).entries.filter(({ runId, role }) => runId === run.id && role === "user")).toHaveLength(1);
  await aWhile(octave);
  expect(player.received(agents)).toHaveLength(2);
  await octave.screenshot(`outage-${player.backendId}-5-continued`);
  await octave.quit();
});

// `outage.test.ts` and `effects.test.ts` have the same end with Claude Code.
playedBy([codex], "an action with an unknown outcome pauses the run, and keeps the queue", async (lab, agents, player) => {
  const octave = await open(lab, agents, player.selection);
  await write(octave, "Publish it");
  const turn = await player.begin(agents, "Publish it");
  turn.says("I publish it.");
  turn.runs("push", "git push origin main");
  await expect(octave.reply.last()).toHaveText("I publish it.");
  agents.goOffline(player.backendId);
  await expect(outage(octave)).toContainText("Connection lost");
  await write(octave, "Then tell me");
  await expect(queued(octave)).toHaveCount(1);
  turn.crash();
  await expect(paused(octave)).toContainText("cannot check whether it took effect");
  await expect(paused(octave)).toContainText("git push origin main");
  await expect(button(octave, "Send again")).toHaveCount(0);
  await octave.screenshot(`outage-${player.backendId}-6-paused`);
  agents.goOnline(player.backendId);
  await aWhile(octave);
  expect(player.received(agents)).toHaveLength(1);
  expect(starts(octave)).toBe(1);
  await queued(octave).getByRole("button", { name: "Send now" }).click();
  (await player.begin(agents, "Then tell me")).completes();
  await expect(queued(octave)).toHaveCount(0);
  await octave.quit();
});

// Both, because sending a prompt twice does harm, and each one says in its own way that it has it.
playedBy([claude, codex], "a prompt that may have arrived is not repeated", async (lab, agents, player) => {
  const octave = await open(lab, agents, player.selection);
  await write(octave, "Send the report");
  await expect.poll(() => player.received(agents).length).toBe(1);
  agents.goOffline(player.backendId);
  if (player === claude) agents.claudes.find(({ received }) => received.length)!.crash();
  else agents.codexes.find(({ starts: turns }) => turns.length)!.crash();
  await expect(paused(octave)).toContainText("did not send it again");
  agents.goOnline(player.backendId);
  await aWhile(octave);
  expect(player.received(agents)).toHaveLength(1);
  await expect(button(octave, "Send again")).toBeVisible();
  await octave.quit();
});

// `outage.test.ts` stops both agents in an outage.
playedBy([codex], "a run that is stopped offline stays stopped", async (lab, agents, player) => {
  let octave = await open(lab, agents, player.selection);
  await write(octave, "Read the log");
  const turn = await player.begin(agents, "Read the log");
  turn.says("Reading.");
  await expect(octave.reply.last()).toHaveText("Reading.");
  agents.goOffline(player.backendId);
  turn.crash();
  await expect(outage(octave)).toContainText("Connection lost");
  await write(octave, "Then the footer");
  await button(octave, "Stop").click();
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("cancelled");
  await expect(queued(octave)).toContainText("because you stopped the reply before it");
  await octave.screenshot(`outage-${player.backendId}-7-stopped`);
  agents.goOnline(player.backendId);
  await aWhile(octave);
  octave = await reopen(lab, agents, octave);
  await aWhile(octave);
  expect((await lastRun(octave))?.status).toBe("cancelled");
  expect(player.received(agents)).toHaveLength(1);
  await octave.quit();
});

// `outage.test.ts` ends Codex in an outage and at its limit.
playedBy([claude], "a connection that keeps dropping is followed every time, and a used-up limit is not", async (lab, agents, player) => {
  const octave = await open(lab, agents, player.selection);
  await write(octave, "Read the log");
  let turn = await player.begin(agents, "Read the log");
  for (const part of ["Part one.", "Part two."]) {
    const seen = player.received(agents).length;
    turn.says(part);
    await expect(octave.reply.last()).toHaveText(part);
    agents.goOffline(player.backendId);
    turn.crash();
    await expect(outage(octave)).toContainText("Connection lost");
    agents.goOnline(player.backendId);
    await expect.poll(() => player.received(agents).length, { timeout: 15_000 }).toBe(seen + 1);
    // The newest one has no words yet.
    const newest = player === claude ? agents.claudes.findLast(({ received }) => received.length) : agents.codexes.findLast(({ starts: turns }) => turns.length);
    const isNewest = (text: string) => text === (newest && ("received" in newest ? newest.received[0]!.text : newest.starts[0]!.text));
    turn = await player.begin({ ...agents, claude: () => Promise.resolve(newest), codex: () => Promise.resolve(newest) } as unknown as StandInAgents, isNewest);
  }
  turn.says("Part three.");
  await expect(octave.reply.last()).toHaveText("Part three.");
  turn.reachesLimit();
  await expect(octave.page.getByText("The agent's usage limit is reached.")).toBeVisible();
  await aWhile(octave);
  expect(player.received(agents)).toHaveLength(3);
  expect((await lastRun(octave))).toMatchObject({ status: "failed", failure: "usage-limit" });
  await octave.quit();
});

test("a plan that Codex finished needs no other turn", async ({ lab, agents }) => {
  const octave = await open(lab, agents, codexAgent);
  await write(octave, "Fix the price");
  const turn = await codex.begin(agents, "Fix the price");
  const agent = await agents.codex("Fix the price");
  agent.plans("turn-1", { "Fix it": "completed", "Test it": "completed" });
  turn.says("Both are done.");
  await expect(octave.reply.last()).toHaveText("Both are done.");
  turn.crash();
  await expect.poll(async () => (await lastRun(octave))?.status).toBe("completed");
  await aWhile(octave);
  expect(codex.received(agents)).toHaveLength(1);
  expect(starts(octave)).toBe(1);
  await octave.quit();
});

test("an agent that keeps ending with a connection is given up after a few times", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const octave = await open(lab, agents, claudeCode);
  await write(octave, "Read the log");
  let seen = 0;
  // The first start, and three more.
  for (let count = 1; count <= 4; count += 1) {
    await expect.poll(() => claude.received(agents).length, { timeout: 30_000 }).toBe(count);
    const agent = agents.claudes.filter(({ received }) => received.length)[seen++]!;
    agent.takes(agent.received[0]!);
    agent.init();
    agent.says(`Part ${count}.`);
    await expect(octave.reply.last()).toHaveText(`Part ${count}.`);
    agent.crash();
  }
  await expect(paused(octave)).toContainText("ended early several times");
  await aWhile(octave);
  expect(claude.received(agents)).toHaveLength(4);
  await octave.quit();
});

test("a command that outlives its agent is ended before the work goes on", async ({ lab, agents }) => {
  const octave = await open(lab, agents, codexAgent);
  await write(octave, "Test the price");
  const turn = await codex.begin(agents, "Test the price");
  turn.says("I test it.");
  turn.runs("test", "pnpm test");
  await expect(octave.reply.last()).toHaveText("I test it.");
  const directory = join(octave.launch.profile.root, "data", "runners");
  const journal = new DatabaseSync(join(directory, readdirSync(directory).find((name) => name.endsWith(".db"))!), { readOnly: true });
  const runner = Number(journal.prepare("SELECT runner FROM state").get()!["runner"]);
  journal.close();
  const commandOf = (pid: number) => { try { return execFileSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], { encoding: "utf8" }); } catch { return ""; } };
  const bridge = processTree(runner).find((pid) => commandOf(pid).includes("bridge.ts"))!;
  process.kill(bridge, "SIGUSR2");
  const find = () => processTree(bridge).find((pid) => commandOf(pid).includes("sleep 97"));
  await expect.poll(find).toBeTruthy();
  const left = find()!;
  try {
    // The supervisor looks every second.
    await octave.page.waitForTimeout(2500);
    turn.crash();
    const next = await codex.begin(agents, isContinuation);
    expect(isAlive(left)).toBe(false);
    next.completes();
    await expect.poll(async () => (await lastRun(octave))?.status).toBe("completed");
  } finally {
    if (isAlive(left)) process.kill(left, "SIGKILL");
  }
  await octave.quit();
});
