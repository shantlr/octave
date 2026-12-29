import { afterEach, expect, test } from "vitest";
import type { Limits } from "../../src/session.ts";
import { FakeClaude } from "./fake-claude.ts";
import { connect, settle } from "./stand-in.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

/** Claude Code works on message A and has a tool running. */
async function working(limits?: Partial<Limits>) {
  const opened = await connect("claude-code", new FakeClaude(), limits);
  ({ close } = opened);
  const { agent, messages } = opened;
  const a = await agent.message(1);
  agent.takes(a);
  agent.init();
  agent.usesTool("tool-1");
  await expect.poll(() => messages.some(({ type }) => type === "activity")).toBe(true);
  return { ...opened, a };
}
const texts = ({ received }: FakeClaude) => received.map(({ text }) => text);
const keyOf = (messages: { type: string }[]) => (messages.findLast(({ type }) => type === "permission") as unknown as { requestId: string }).requestId;

test("a message is pending until Claude reads it, joins the run and shares its usage", async () => {
  const { agent, a, connection, messages, told, until } = await working();
  connection.steer("B", "B");
  const b = await agent.message(2);
  await settle();
  expect(connection.pendingSteers).toEqual(["B"]);
  expect(told()).toEqual([]);

  agent.toolEnds("tool-1");
  agent.folds(b);
  await until("B read");
  expect(connection.pendingSteers).toEqual([]);
  agent.says("done");
  agent.result([a, b], 100);
  agent.idle();
  await until("completed");
  expect(told()).toEqual(["B read", '"done"', "100 tokens", "completed"]);
  expect(messages.map((message) => "sequence" in message && message.sequence)).toEqual(messages.map((_, index) => index + 1));
});

test("a message from before the agent works waits for it", async () => {
  const opened = await connect("claude-code", new FakeClaude());
  ({ close } = opened);
  const { agent, connection, until } = opened;
  connection.steer("B", "B");
  const a = await agent.message(1);
  await settle();
  expect(texts(agent)).toEqual(["A"]);
  agent.takes(a);
  agent.folds(await agent.message(2));
  await until("B read");
  expect(agent.received[1]!.priority).toBe("next");
});

test.each(["allow", "deny"] as const)("messages wait for an open permission, and join the same turn after %s", async (decision) => {
  const { agent, a, connection, messages, told, until } = await working();
  const answer = agent.asks("tool-1");
  await until("asks");
  connection.steer("B", "B");
  connection.steer("C", "C");
  await settle();
  expect(texts(agent)).toEqual(["A"]);
  expect(connection.pendingSteers).toEqual(["B", "C"]);

  connection.answer(keyOf(messages), decision);
  expect(await answer).toMatchObject({ behavior: decision });
  const b = await agent.message(2);
  const c = await agent.message(3);
  // `later` would have started a second turn.
  expect([b, c].map(({ text, priority }) => [text, priority])).toEqual([["B", "next"], ["C", "next"]]);
  agent.toolEnds("tool-1");
  agent.folds(b);
  agent.folds(c);
  agent.result([a, b, c], 100);
  agent.idle();
  await until("completed");
  expect(told()).toEqual(["asks", "B read", "C read", "100 tokens", "completed"]);
});

test("with two open permissions, a message waits for both", async () => {
  const { agent, connection, messages, until } = await working();
  void agent.asks("tool-1");
  await until("asks");
  const first = keyOf(messages);
  agent.usesTool("tool-2");
  void agent.asks("tool-2");
  await expect.poll(() => keyOf(messages)).not.toBe(first);
  connection.steer("B", "B");
  connection.answer(first, "allow");
  await settle();
  expect(texts(agent)).toEqual(["A"]);
  connection.answer(keyOf(messages), "allow");
  expect(await agent.message(2)).toMatchObject({ text: "B", priority: "next" });
});

/** Claude Code asked in the moment in which B was sent, so nothing could hold B back. It puts B off, and finishes A. */
async function putOff(limits?: Partial<Limits>) {
  const opened = await working(limits);
  const { agent, a, connection, messages, until, gate } = opened;
  gate.shut();
  const answer = agent.asks("tool-1");
  await gate.holds("requires_action");
  connection.steer("B", "B");
  const b = await agent.message(2);
  expect(b.priority).toBe("later");
  gate.open();
  await until("asks");
  connection.answer(keyOf(messages), "allow");
  await answer;
  agent.toolEnds("tool-1");
  agent.says("one");
  return { ...opened, b, finish: () => agent.result([a], 100) };
}

test("a permission in the same moment: the message gets a run of its own, with its own usage", async () => {
  const { agent, b, connection, told, until, finish } = await putOff();
  finish();
  await until("completed");
  expect(connection.pendingSteers).toEqual(["B"]);
  agent.takes(b);
  agent.says("two");
  agent.result([b], 40);
  agent.idle();
  await until("40 tokens");
  expect(told()).toEqual(["asks", '"one"', "100 tokens", "completed", "B read, new run", '"two"', "40 tokens", "completed"]);
  expect(texts(agent)).toEqual(["A", "B"]);
});

test("the end of one turn and all of the next in one breath stay two runs", async () => {
  const { agent, b, gate, told, until, finish } = await putOff();
  await until('"one"');
  gate.shut();
  finish();
  agent.takes(b);
  agent.says("two");
  agent.result([b], 40);
  agent.idle();
  await gate.holds('"totalTokens":40');
  gate.open();
  await until("40 tokens");
  expect(told()).toEqual(["asks", '"one"', "100 tokens", "completed", "B read, new run", '"two"', "40 tokens", "completed"]);
});

test("a used up plan also returns what waits for the next turn, so paid credits do not take over", async () => {
  const { agent, told, until, finish } = await putOff();
  agent.send({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour" } });
  await until("B returned");
  await agent.interrupted();
  finish();
  agent.idle();
  await until("failed usage-limit");
  expect(told()).toEqual(["asks", '"one"', "B returned", "100 tokens", "failed usage-limit"]);
});

test("two answers in one turn stay one run, and its usage says that it is not complete", async () => {
  const { agent, a, connection, messages, told } = await working();
  connection.steer("B", "B");
  const b = await agent.message(2);
  // Claude Code reads it only after the last tool. The adapter keeps the turn open for it.
  agent.says("one");
  agent.result([a], 100);
  agent.takes(b);
  agent.says("two");
  agent.result([b], 40);
  agent.idle();
  await expect.poll(() => told().at(-1)).toBe("completed");
  expect(told()).toEqual(['"one"', "B read", '"\n\ntwo"', "40 tokens, incomplete", "completed"]);
  expect(messages.find(({ type }) => type === "usage")).toMatchObject({ usage: { leftOut: "earlier-answers", costUsd: 0.00014 } });
});

test("stop never sends a waiting message, and later ones come back at once", async () => {
  const { agent, a, connection, told, until } = await working();
  void agent.asks("tool-1");
  await until("asks");
  connection.steer("B", "B");
  connection.cancel();
  expect(told()).toEqual(["asks", "request expired", "B returned"]);
  connection.steer("C", "C");
  expect(told().at(-1)).toBe("C returned");
  await agent.interrupted();
  agent.takesBackRequest("tool-1");
  agent.aborted([a], 100);
  agent.idle();
  await until("cancelled");
  connection.steer("D", "D");
  await settle();
  expect(told().slice(4)).toEqual(["100 tokens", "cancelled", "D returned"]);
  expect(texts(agent)).toEqual(["A"]);
});

test("stop returns a message that Claude did not read, also when both leave together", async () => {
  const { agent, a, connection, told, until } = await working();
  connection.steer("B", "B");
  await agent.message(2);
  connection.steer("C", "C");
  connection.cancel();
  await until("B returned");
  await until("C returned");
  await agent.interrupted();
  agent.aborted([a], 100);
  agent.idle();
  await until("cancelled");
  expect(told()).toEqual(["B returned", "C returned", "100 tokens", "cancelled"]);
});

test("stop before Claude read the first message is a stop, not an error", async () => {
  const opened = await connect("claude-code", new FakeClaude());
  ({ close } = opened);
  const { agent, connection, told, until } = opened;
  await agent.message(1);
  connection.steer("B", "B");
  connection.cancel();
  await until("cancelled");
  expect(told()).toEqual(["B returned", "cancelled"]);
  expect(texts(agent)).toEqual(["A"]);
});

test("stop between two turns returns the message, and the finished run stays finished", async () => {
  const { agent, connection, told, until, finish } = await putOff();
  finish();
  await until("completed");
  connection.steer("C", "C");
  connection.cancel();
  await until("B returned");
  await settle();
  expect(told()).toEqual(["asks", '"one"', "100 tokens", "completed", "C returned", "B returned"]);
  expect(connection.pendingSteers).toEqual([]);
  expect(texts(agent)).toEqual(["A", "B"]);
});

test("the second run can be written to and stopped as well", async () => {
  const { agent, b, connection, told, until, finish } = await putOff();
  finish();
  agent.takes(b);
  await until("B read, new run");
  connection.steer("C", "C");
  const c = await agent.message(3);
  agent.folds(c);
  await until("C read");
  connection.cancel();
  await agent.interrupted();
  agent.aborted([b, c], 40);
  agent.idle();
  await until("cancelled");
  expect(told()).toEqual(["asks", '"one"', "100 tokens", "completed", "B read, new run", "C read", "40 tokens", "cancelled"]);
});

test("a message that was read before starts no run when it is given again between two turns", async () => {
  const { agent, a, b, connection, told, until } = await putOff();
  connection.steer("C", "C");
  const c = await agent.message(3);
  agent.folds(c);
  await until("C read");
  agent.result([a, c], 100);
  await until("completed");
  connection.steer("C", "C");
  expect(told().at(-1)).toBe("C read");
  agent.takes(b);
  await until("B read, new run");
});

test("a message that never gets a verdict becomes uncertain in time", async () => {
  const { agent, connection, told, until, finish } = await putOff({ settle: 100 });
  finish();
  await until("B uncertain");
  connection.steer("B", "B");
  await settle();
  expect(told()).toEqual(["asks", '"one"', "100 tokens", "completed", "B uncertain", "B uncertain"]);
  expect(texts(agent)).toEqual(["A", "B"]);
});

test("one message reaches Claude once, however often it is given", async () => {
  const { agent, connection, told, until } = await working();
  connection.steer("A", "A");
  connection.steer("B", "same");
  connection.steer("B", "same");
  connection.steer("C", "same");
  agent.folds(await agent.message(2));
  await until("B read");
  connection.steer("B", "same");
  agent.folds(await agent.message(3));
  await until("C read");
  await settle();
  expect(texts(agent)).toEqual(["A", "same", "same"]);
  expect(told()).toEqual(["B read", "B read", "C read"]);
});

test("a lost adapter: what was sent is uncertain, what waited comes back, and nothing is sent again", async () => {
  const { agent, adapter, connection, told, until } = await working();
  connection.steer("B", "B");
  await agent.message(2);
  void agent.asks("tool-1");
  await until("asks");
  connection.steer("C", "C");
  process.kill(-adapter.pid!, "SIGKILL");
  await until("disconnected");
  connection.steer("B", "B");
  connection.steer("D", "D");
  expect(told().filter((line) => !line.startsWith("request"))).toEqual(["asks", "B uncertain", "C returned", "disconnected", "B uncertain", "D returned"]);
  expect(texts(agent)).toEqual(["A", "B"]);
});

test("an agent that ends before it reads the message leaves it uncertain", async () => {
  const { agent, connection, told, until } = await working();
  connection.steer("B", "B");
  await agent.message(2);
  agent.crash();
  await until("disconnected");
  expect(told()).toEqual(["B uncertain", "disconnected"]);
});

test("closing gives every open message a verdict, and nothing else", async () => {
  const { agent, connection, told, until } = await working();
  connection.steer("B", "B");
  await agent.message(2);
  void agent.asks("tool-1");
  await until("asks");
  connection.steer("C", "C");
  connection.close();
  connection.steer("D", "D");
  expect(told()).toEqual(["asks", "C returned", "B uncertain", "D returned"]);
});

test("Claude Bash without a verified cwd requires a new answer on every retry", async () => {
  const { agent, connection, messages, told, until } = await working();
  const bash = { name: "Bash", input: { command: "pnpm install --frozen-lockfile --ignore-scripts" } };
  agent.toolEnds("tool-1");
  agent.usesTool("tool-2", bash);
  const first = agent.asks("tool-2", bash);
  await until("asks");
  expect(messages.find(({ type }) => type === "permission")).not.toHaveProperty("canAllowSession");
  connection.answer(keyOf(messages), "allow");
  expect(await first).toMatchObject({ behavior: "allow" });
  agent.toolEnds("tool-2");
  agent.usesTool("tool-3", bash);
  const retry = agent.asks("tool-3", bash);
  await expect.poll(told).toEqual(["asks", "asks"]);
  connection.answer(keyOf(messages), "deny");
  expect(await retry).toMatchObject({ behavior: "deny" });
  expect(told()).toEqual(["asks", "asks"]);
});
