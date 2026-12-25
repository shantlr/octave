import { afterEach, expect, test } from "vitest";
import type { TimedStep } from "../../live/steering/client.ts";
import { FakeCodex } from "./fake-codex.ts";
import { open, settle, story } from "./stand-in.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const isIdle = (step: TimedStep) => step.type === "state" && step.state === "idle";
const idles = (steps: TimedStep[]) => steps.filter(isIdle);

/** Codex works on message A and has a command running. */
async function working() {
  const opened = await open("codex", new FakeCodex());
  ({ close } = opened);
  const { client, agent } = opened;
  await client.requireSubscription();
  const first = client.prompt("A");
  const a = await agent.started(1);
  agent.records(a);
  await first.settled;
  agent.runsCommand(a.turnId, "command-1");
  await client.until((step) => step.type === "tool");
  return { ...opened, turnId: a.turnId };
}

test("codex announces steering", async () => {
  expect((await working()).client.supportsSteering).toBe(true);
});

test("tool call: a prompt joins the turn and is answered when Codex records it, and both share one usage report", async () => {
  const { client, agent, turnId } = await working();
  const second = client.prompt("B");
  const b = await agent.steered(1);
  await settle();
  expect(story(client)).not.toContain("B answered");
  agent.records(b);
  expect(await second.settled).toMatchObject({ type: "answered", messageId: b.clientId });
  agent.commandEnds(turnId, "command-1");
  agent.says(turnId, "done");
  agent.uses(turnId, 100);
  agent.uses(turnId, 40);
  agent.completes(turnId);
  await client.until(isIdle);
  expect(story(client)).toEqual(["send A", "running", "A recorded", "A answered", "send B", "B recorded", "B answered", '"done"', "idle end_turn 140"]);
  expect(agent.starts).toHaveLength(1);
});

test("tool call: the extension answers earlier, when Codex accepts the message, and names no message", async () => {
  const { client, agent, turnId } = await working();
  const answer = await client.steer("B").settled;
  expect(answer).toMatchObject({ outcome: "injected" });
  expect(answer).not.toHaveProperty("messageId");
  expect(story(client)).not.toContain("B recorded");
  agent.records(agent.steers[0]!);
  await client.until((step) => step.type === "recorded" && step.text === "B");
  agent.uses(turnId, 140);
  agent.completes(turnId);
  await client.until(isIdle);
  expect(story(client).slice(-3)).toEqual(["B injected", "B recorded", "idle end_turn 140"]);
});

test("accepted but never recorded: only the prompt reports the loss", async () => {
  const { client, agent, turnId } = await working();
  const viaPrompt = client.prompt("B");
  await agent.steered(1);
  // The adapter hands over one message at a time, so the extension needs a turn of its own.
  agent.completes(turnId);
  expect(await viaPrompt.settled).toMatchObject({ type: "refused", code: -32603 });
  await client.until(isIdle);

  client.prompt("C");
  const c = await agent.started(2);
  agent.records(c);
  await client.until((step) => step.type === "answered" && step.key === "C");
  expect(await client.steer("D").settled).toMatchObject({ outcome: "injected" });
  agent.completes(c.turnId);
  await client.until(() => idles(client.steps).length === 2);
  await settle();
  expect(story(client)).not.toContain("D recorded");
  expect(story(client).at(-1)).toMatch(/^idle/);
});

test.each([["prompt", []], ["steer", ["B injected"]]] as const)("pending permission: a message by %s leaves the request open, and is recorded after the decision", async (via, early) => {
  const { client, agent, turnId } = await working();
  const decision = agent.asks(turnId, "command-1");
  await client.until(({ type }) => type === "asked");
  const second = client[via]("B");
  const b = await agent.steered(1);
  await settle();
  expect(client.openRequests).toEqual([1]);
  expect(story(client).slice(story(client).indexOf("send B") + 1)).toEqual(early);

  client.answer(1, "allow_once");
  expect(await decision).toEqual({ decision: "accept" });
  agent.records(b);
  await second.settled;
  await client.until((step) => step.type === "recorded" && step.text === "B");
  expect(agent.starts).toHaveLength(1);
});

test("stop: a prompt that was not recorded yet is refused", async () => {
  const { client, agent, turnId } = await working();
  const second = client.prompt("B");
  await agent.steered(1);
  agent.uses(turnId, 100);
  client.stop();
  await agent.interrupted();
  agent.completes(turnId, "interrupted");
  expect(await second.settled).toMatchObject({ type: "refused", code: -32800 });
  await client.until(isIdle);
  await settle();
  expect(story(client).filter((line) => line.startsWith("idle"))).toEqual(["idle cancelled 100"]);
  expect(agent.starts).toHaveLength(1);
});

test("stop: an open request is taken back", async () => {
  const { client, agent, turnId } = await working();
  const decision = agent.asks(turnId, "command-1");
  await client.until(({ type }) => type === "asked");
  client.stop();
  expect(await decision).toEqual({ decision: "cancel" });
  await agent.interrupted();
  agent.completes(turnId, "interrupted");
  await client.until(isIdle);
  expect(client.openRequests).toEqual([]);
});

test("stop or deny: what the extension accepted during a permission is dropped without a word", async () => {
  const { client, agent, turnId } = await working();
  const decision = agent.asks(turnId, "command-1");
  await client.until(({ type }) => type === "asked");
  expect(await client.steer("B").settled).toMatchObject({ outcome: "injected" });
  client.answer(1, "reject_once");
  expect(await decision).toEqual({ decision: "cancel" });
  agent.completes(turnId, "interrupted");
  await client.until(isIdle);
  await settle();
  // The end of the turn without the repeated message is the only sign.
  expect(story(client).slice(-3)).toEqual(["B injected", "running", "idle cancelled null"]);
});

test("order: a message that Codex did not record yet holds back every later one", async () => {
  const { client, agent } = await working();
  client.prompt("B");
  const third = client.steer("C");
  const b = await agent.steered(1);
  await settle();
  expect(agent.steers).toHaveLength(1);
  agent.records(b);
  await third.settled;
  expect(agent.steers.map(({ text }) => text)).toEqual(["B", "C"]);
});

test("stop: right after it, the extension hands the message back and a prompt starts a new turn", async () => {
  const { client, agent, turnId } = await working();
  client.stop();
  await agent.interrupted();
  expect(await client.steer("B").settled).toMatchObject({ outcome: "promptRequired" });
  const third = client.prompt("C");
  await settle();
  expect(agent.starts).toHaveLength(1);
  agent.completes(turnId, "interrupted");
  const c = await agent.started(2);
  agent.records(c);
  await third.settled;
  expect(agent.steers).toEqual([]);
});

test("interrupted delivery: the agent ends before it records the message", async () => {
  const { client, agent } = await working();
  const second = client.prompt("B");
  await agent.steered(1);
  agent.crash();
  expect((await second.settled).type).toBe("refused");
  expect(await client.until(isIdle)).toMatchObject({ stopReason: "error" });
});

test("interrupted delivery: a lost adapter says nothing about the message, also when the agent took it", async () => {
  const { client, agent, adapter } = await working();
  agent.onSteer = () => {};
  const second = client.steer("B");
  await agent.steered(1);
  process.kill(-adapter.pid!, "SIGKILL");
  const settled = await second.settled;
  expect(settled.type).toBe("refused");
  expect((settled as { code?: number }).code).not.toBe(-32800);
  expect(idles(client.steps)).toEqual([]);
});

test("duplicates: a prompt with one key reaches Codex once, the extension has no key and sends twice", async () => {
  const { client, agent } = await working();
  const [second, again] = [client.prompt("B"), client.prompt("B")];
  const b = await agent.steered(1);
  agent.records(b);
  const answers = [await second.settled, await again.settled, await client.prompt("B").settled];
  expect(answers.map((answer) => (answer as { messageId?: string }).messageId)).toEqual([b.clientId, b.clientId, b.clientId]);
  expect(agent.steers).toHaveLength(1);

  await client.steer("C").settled;
  await client.steer("C").settled;
  expect(agent.steers.map(({ text }) => text)).toEqual(["B", "C", "C"]);
});

test.each([
  ["prompt", {}, undefined, [100, 40]],
  // The adapter starts this turn by itself, and then nobody reports its 40 tokens.
  ["steer", { hostOwnsIdle: false }, "startedNewTurn", [100, null]],
  ["steer", { hostOwnsIdle: true }, "promptRequired", [100]],
] as const)("finishing during dispatch: %s %o", async (via, options, outcome, reports) => {
  const turns = reports.length;
  const { client, agent, turnId } = await working();
  // Codex finishes the turn while the message is on its way to it.
  agent.onSteer = (_, refuse) => {
    agent.uses(turnId, 100);
    agent.completes(turnId);
    refuse("no active turn to steer");
  };
  const second = via === "prompt" ? client.prompt("B") : client.steer("B", "B", options);
  await agent.steered(1);
  if (turns === 2) {
    const b = await agent.started(2);
    agent.records(b);
    agent.uses(b.turnId, 40);
    await second.settled;
    agent.completes(b.turnId);
  }
  expect(await second.settled).toMatchObject({ type: "answered", ...(outcome && { outcome }) });
  await client.until(() => idles(client.steps).length === turns);
  await settle();
  expect(agent.starts).toHaveLength(turns);
  expect(idles(client.steps).map((step) => step.type === "state" && step.tokens)).toEqual(reports);
});

test("idle: the extension hands the message back without a turn", async () => {
  const { client, agent, turnId } = await working();
  agent.completes(turnId);
  await client.until(isIdle);
  expect(await client.steer("B").settled).toMatchObject({ outcome: "promptRequired" });
  await settle();
  expect(agent.starts).toHaveLength(1);
  expect(agent.steers).toEqual([]);
});

test("a waiting prompt cannot be taken back once Codex has it", async () => {
  const { client, agent } = await working();
  const second = client.prompt("B");
  const b = await agent.steered(1);
  second.withdraw();
  await settle();
  expect(story(client).at(-1)).toBe("send B");
  agent.records(b);
  expect((await second.settled).type).toBe("answered");
});
