import { afterEach, expect, test } from "vitest";
import type { TimedStep } from "../../live/steering/client.ts";
import { FakeClaude } from "./fake-claude.ts";
import { open, settle, story } from "./stand-in.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const isIdle = (step: TimedStep) => step.type === "state" && step.state === "idle";
const idles = (steps: TimedStep[]) => steps.filter(isIdle);

/** Claude Code works on message A and has a tool running. */
async function working() {
  const opened = await open("claude-code", new FakeClaude());
  ({ close } = opened);
  const { client, agent } = opened;
  await client.requireSubscription();
  const first = client.prompt("A");
  const a = await agent.message(1);
  agent.takes(a);
  agent.init();
  await first.settled;
  agent.usesTool("tool-1");
  await client.until((step) => step.type === "tool");
  return { ...opened, a };
}

test("claude does not announce steering", async () => {
  const { client } = await working();
  expect(client.supportsSteering).toBe(false);
  expect(await client.steer("B").settled).toMatchObject({ type: "refused", code: -32601 });
});

test("tool call: a message is answered when Claude reads it, not when it is sent, and both share one usage report", async () => {
  const { client, agent, a } = await working();
  const second = client.prompt("B");
  const b = await agent.message(2);
  expect(b.priority).toBe("next");
  await settle();
  expect(story(client)).not.toContain("B answered");

  agent.toolEnds("tool-1");
  agent.folds(b);
  expect(await second.settled).toMatchObject({ type: "answered", messageId: b.uuid });
  agent.says("done");
  agent.result([a, b], 100);
  agent.idle();
  await client.until(isIdle);
  expect(story(client)).toEqual(["send A", "A recorded", "A answered", "running", "send B", "B recorded", "B answered", '"done"', "idle end_turn 100"]);
});

test("after the last tool: the message gets an answer of its own in the same turn, and the report of the turn misses the first answer", async () => {
  const { client, agent, a } = await working();
  agent.toolEnds("tool-1");
  const second = client.prompt("B");
  const b = await agent.message(2);
  agent.says("one");
  agent.result([a], 100);
  await settle();
  expect(idles(client.steps)).toEqual([]);

  agent.takes(b);
  await second.settled;
  agent.says("two");
  agent.result([b], 40);
  agent.idle();
  await client.until(isIdle);
  // 140 tokens were used. Only the running cost, which counts from the start of the program, has all of them.
  // It comes once per answer, so more than one in a turn shows that the report is not complete.
  expect(story(client).at(-1)).toBe("idle end_turn 40");
  expect(client.steps.filter(({ type }) => type === "cost")).toMatchObject([{ usd: 0.0001 }, { usd: 0.00014 }]);
});

test("pending permission: the message waits for the whole turn, then starts a second one", async () => {
  const { client, agent, a } = await working();
  const decision = agent.asks("tool-1");
  await client.until(({ type }) => type === "asked");
  const second = client.prompt("B");
  const b = await agent.message(2);
  expect(b.priority).toBe("later");
  await settle();
  // The message neither answers nor removes the request.
  expect(client.openRequests).toEqual([1]);

  client.answer(1, "allow_once");
  expect(await decision).toMatchObject({ behavior: "allow" });
  agent.toolEnds("tool-1");
  agent.says("one");
  agent.result([a], 100);
  await client.until(isIdle);
  expect(story(client)).not.toContain("B answered");

  agent.takes(b);
  await second.settled;
  agent.says("two");
  agent.result([b], 40);
  agent.idle();
  await client.until((step) => step.type === "state" && step.tokens === 40);
  expect(story(client).slice(story(client).indexOf("idle end_turn 100"))).toEqual(["idle end_turn 100", "B recorded", "B answered", "running", '"two"', "idle end_turn 40"]);
});

test("stop: a message that was not read yet is refused and dropped, together with an open request", async () => {
  const { client, agent, a } = await working();
  void agent.asks("tool-1");
  await client.until(({ type }) => type === "asked");
  const second = client.prompt("B");
  await agent.message(2);
  client.stop();
  expect(await second.settled).toMatchObject({ type: "refused", code: -32800 });
  await agent.interrupted();
  expect(agent.interrupts[0]).toMatchObject({ cancel_queued: true });
  agent.takesBackRequest("tool-1");
  agent.aborted([a], 100);
  agent.idle();
  await client.until(isIdle);
  expect(story(client).slice(-3)).toEqual(["B refused -32800", "takes request back", "idle cancelled 100"]);
  expect(client.openRequests).toEqual([]);
});

test("stop: a message sent right after it is answered, but inside the stopped turn, which then looks cancelled", async () => {
  const { client, agent, a } = await working();
  client.stop();
  const second = client.prompt("B");
  // The adapter waits for Claude Code to confirm the stop. The result of the stopped answer comes after that.
  const b = await agent.message(2);
  expect(b.priority).toBe("next");
  agent.aborted([a], 100);
  agent.idle();
  await settle();
  expect(idles(client.steps)).toEqual([]);

  agent.takes(b);
  await second.settled;
  agent.says("two");
  agent.result([b], 40);
  agent.idle();
  await client.until(isIdle);
  expect(story(client).slice(-3)).toEqual(["B answered", '"two"', "idle cancelled 40"]);
});

test("stop: a message sent after the end of the stopped turn gets a turn of its own", async () => {
  const { client, agent, a } = await working();
  client.stop();
  await agent.interrupted();
  agent.aborted([a], 100);
  agent.idle();
  await client.until(isIdle);
  client.prompt("B");
  const b = await agent.message(2);
  agent.takes(b);
  agent.result([b], 40);
  agent.idle();
  await client.until((step) => step.type === "state" && step.tokens === 40);
  expect(story(client).filter((line) => line.startsWith("idle"))).toEqual(["idle cancelled 100", "idle end_turn 40"]);
});

test("interrupted delivery: the agent ends before it reads the message", async () => {
  const { client, agent } = await working();
  const second = client.prompt("B");
  await agent.message(2);
  agent.crash();
  expect(await second.settled).toMatchObject({ type: "refused", code: -32603 });
  expect(await client.until(isIdle)).toMatchObject({ stopReason: "error", tokens: null });
});

test("interrupted delivery: a lost adapter says nothing about the message, also when the agent read it", async () => {
  const { client, agent, adapter } = await working();
  const second = client.prompt("B");
  const b = await agent.message(2);
  process.kill(-adapter.pid!, "SIGKILL");
  agent.folds(b);
  const settled = await second.settled;
  expect(settled.type).toBe("refused");
  expect((settled as { code?: number }).code).not.toBe(-32800);
  expect(idles(client.steps)).toEqual([]);
});

test("duplicates: one key reaches Claude once, before and after it was read", async () => {
  const { client, agent } = await working();
  const [second, again] = [client.prompt("B"), client.prompt("B")];
  const b = await agent.message(2);
  agent.folds(b);
  const answers = [await second.settled, await again.settled, await client.prompt("B").settled];
  expect(answers.map((answer) => (answer as { messageId?: string }).messageId)).toEqual([b.uuid, b.uuid, b.uuid]);
  await settle();
  expect(agent.received.map(({ text }) => text)).toEqual(["A", "B"]);
});

test("duplicates: without a key, or after a refusal, the same text is a new message", async () => {
  const { client, agent } = await working();
  client.prompt("B", "B", { isKeyed: false });
  client.prompt("B", "B", { isKeyed: false });
  await agent.message(3);
  const keyed = client.prompt("C");
  const before = await agent.message(4);
  client.stop();
  await keyed.settled;
  client.prompt("C");
  const after = await agent.message(5);
  expect(after.text).toBe("C");
  expect(after.uuid).not.toBe(before.uuid);
});

test("finishing during dispatch: a message that arrives after the end starts a second turn, and nothing can forbid it", async () => {
  const { client, agent, a } = await working();
  agent.toolEnds("tool-1");
  agent.result([a], 100);
  agent.idle();
  await client.until(isIdle);
  const second = client.prompt("B");
  const b = await agent.message(2);
  expect(b.priority).toBeUndefined();
  agent.takes(b);
  await second.settled;
  agent.result([b], 40);
  agent.idle();
  await client.until((step) => step.type === "state" && step.tokens === 40);
  expect(story(client).filter((line) => line === "running")).toHaveLength(2);
});

test.each([[true, "refused"], [false, "answered"]] as const)("taking a waiting message back works only before Claude reads it (%s)", async (canWithdraw, outcome) => {
  const { client, agent } = await working();
  agent.canWithdraw = canWithdraw;
  const second = client.prompt("B");
  const b = await agent.message(2);
  second.withdraw();
  if (!canWithdraw) {
    await settle();
    expect(story(client).at(-1)).toBe("send B");
    agent.folds(b);
  }
  expect((await second.settled).type).toBe(outcome);
  expect(agent.withdrawals).toEqual([b.uuid]);
  expect(agent.interrupts).toEqual([]);
});
