import { afterEach, expect, test } from "vitest";
import { FakeCodex } from "./fake-codex.ts";
import { connect, settle } from "./stand-in.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

/** Codex works on message A and has a command running. */
async function working() {
  const opened = await connect("codex", new FakeCodex());
  ({ close } = opened);
  const { agent, messages } = opened;
  const a = await agent.started(1);
  agent.records(a);
  agent.runsCommand(a.turnId, "command-1");
  await expect.poll(() => messages.some(({ type }) => type === "activity")).toBe(true);
  return { ...opened, turnId: a.turnId };
}
const texts = ({ steers }: FakeCodex) => steers.map(({ text }) => text);
const keyOf = (messages: { type: string }[]) => (messages.findLast(({ type }) => type === "permission") as unknown as { requestId: string }).requestId;

test("accepted is not read: a message is pending until Codex repeats it, and shares the usage of the run", async () => {
  const { agent, turnId, connection, told, until } = await working();
  connection.steer("B", "B");
  const b = await agent.steered(1);
  await settle();
  expect(connection.pendingSteers).toEqual(["B"]);
  expect(told()).toEqual([]);
  agent.records(b);
  await until("B read");
  agent.says(turnId, "done");
  agent.uses(turnId, 100);
  agent.uses(turnId, 40);
  agent.completes(turnId);
  await until("completed");
  expect(told()).toEqual(["B read", '"done"', "140 tokens", "completed"]);
  expect(agent.starts).toHaveLength(1);
});

test("messages go one at a time, so two with the same text are told apart", async () => {
  const { agent, connection, told, until } = await working();
  for (const id of ["B", "C", "D"]) connection.steer(id, id === "D" ? "other" : "same");
  const b = await agent.steered(1);
  await settle();
  expect(texts(agent)).toEqual(["same"]);
  agent.records(b);
  await until("B read");
  const c = await agent.steered(2);
  await settle();
  // The repetition of B, start and end, did not count for C.
  expect(told()).toEqual(["B read"]);
  expect(texts(agent)).toEqual(["same", "same"]);
  agent.records(c);
  agent.records(await agent.steered(3));
  await until("D read");
  expect(told()).toEqual(["B read", "C read", "D read"]);
});

test("one message reaches Codex once, although the extension has no key", async () => {
  const { agent, connection, told, until } = await working();
  connection.steer("B", "B");
  connection.steer("B", "B");
  agent.records(await agent.steered(1));
  await until("B read");
  connection.steer("B", "B");
  await settle();
  expect(texts(agent)).toEqual(["B"]);
  expect(told()).toEqual(["B read", "B read"]);
});

test("during a permission, a message goes out at once and is read after Allow", async () => {
  const { agent, turnId, connection, messages, told, until } = await working();
  const answer = agent.asks(turnId, "command-1");
  await until("asks");
  connection.steer("B", "B");
  const b = await agent.steered(1);
  await settle();
  expect(told()).toEqual(["asks"]);
  connection.answer(keyOf(messages), "allow");
  expect(await answer).toEqual({ decision: "accept" });
  agent.records(b);
  await until("B read");
});

test("what Codex accepted and dropped after Deny comes back", async () => {
  const { agent, turnId, connection, messages, told, until } = await working();
  const answer = agent.asks(turnId, "command-1");
  await until("asks");
  connection.steer("B", "B");
  connection.steer("C", "C");
  await agent.steered(1);
  await settle();
  connection.answer(keyOf(messages), "deny");
  await answer;
  agent.completes(turnId, "interrupted");
  await until("cancelled");
  expect(told()).toEqual(["asks", "C returned", "B returned", "cancelled"]);
  expect(texts(agent)).toEqual(["B"]);
  expect(agent.starts).toHaveLength(1);
});

test("stop never sends a waiting message, and returns the accepted one that Codex dropped", async () => {
  const { agent, turnId, connection, told, until } = await working();
  connection.steer("B", "B");
  connection.steer("C", "C");
  await agent.steered(1);
  await settle();
  connection.cancel();
  connection.steer("D", "D");
  expect(told()).toEqual(["C returned", "D returned"]);
  await agent.interrupted();
  // Before the end of the turn, it could still have been read.
  expect(connection.pendingSteers).toEqual(["B"]);
  agent.completes(turnId, "interrupted");
  await until("cancelled");
  await settle();
  expect(told()).toEqual(["C returned", "D returned", "B returned", "cancelled"]);
  expect(texts(agent)).toEqual(["B"]);
  expect(agent.starts).toHaveLength(1);
});

test("a message that Codex read right before the stop took effect counts as read", async () => {
  const { agent, turnId, connection, told, until } = await working();
  connection.steer("B", "B");
  const b = await agent.steered(1);
  connection.cancel();
  agent.records(b);
  await agent.interrupted();
  agent.completes(turnId, "interrupted");
  await until("cancelled");
  expect(told()).toEqual(["B read", "cancelled"]);
});

test("the turn ends while a message is on its way: it comes back, and no turn starts", async () => {
  const { agent, turnId, connection, told, until } = await working();
  agent.onSteer = (_, refuse) => {
    agent.uses(turnId, 100);
    agent.completes(turnId);
    refuse("no active turn to steer");
  };
  connection.steer("B", "B");
  connection.steer("C", "C");
  await until("completed");
  await until("B returned");
  connection.steer("D", "D");
  await settle();
  expect([...told()].sort()).toEqual(["100 tokens", "B returned", "C returned", "D returned", "completed"]);
  expect(texts(agent)).toEqual(["B"]);
  expect(agent.starts).toHaveLength(1);
});

test("a message that Codex accepted in its last moment and then dropped comes back", async () => {
  const { agent, turnId, connection, told, until } = await working();
  agent.onSteer = (accept) => {
    accept();
    agent.completes(turnId);
  };
  connection.steer("B", "B");
  await until("completed");
  await until("B returned");
  expect([...told()].sort()).toEqual(["B returned", "completed"]);
  expect(agent.starts).toHaveLength(1);
});

test("after an unclear answer, nothing else is sent in this turn", async () => {
  const { agent, turnId, connection, told, until } = await working();
  agent.onSteer = (_, refuse) => refuse("something else");
  connection.steer("B", "same");
  connection.steer("C", "same");
  await until("B uncertain");
  connection.steer("B", "same");
  await settle();
  expect(texts(agent)).toEqual(["same"]);
  expect(connection.pendingSteers).toEqual(["C"]);
  agent.completes(turnId);
  await until("completed");
  expect(told()).toEqual(["B uncertain", "B uncertain", "C returned", "completed"]);
});

test.each([["before", false], ["after", true]])("a connection lost %s Codex accepted the message leaves it uncertain", async (_, isAccepted) => {
  const { agent, adapter, connection, told, until } = await working();
  if (!isAccepted) agent.onSteer = () => {};
  connection.steer("B", "B");
  connection.steer("C", "C");
  await agent.steered(1);
  await settle();
  process.kill(-adapter.pid!, "SIGKILL");
  await until("disconnected");
  connection.steer("B", "B");
  expect(told().slice(-2)).toEqual(["disconnected", "B uncertain"]);
  expect(told().slice(0, 2).sort()).toEqual(["B uncertain", "C returned"]);
  expect(texts(agent)).toEqual(["B"]);
});

test("session approval answers only exact retries through the Codex adapter", async () => {
  const { agent, turnId, connection, messages, told, until } = await working();
  const command = "/bin/zsh -lc '/Users/me/.volta/tools/image/node/22.23.2/bin/node tools/e2e.ts --scenario conversation --grep attachments'";
  const first = agent.asks(turnId, "command-1", command);
  await until("asks");
  expect(messages.find(({ type }) => type === "permission")).toMatchObject({ canAllowSession: true, title: command });
  connection.answer(keyOf(messages), "allow-session");
  expect(await first).toEqual({ decision: "accept" });
  expect(await agent.asks(turnId, "command-2", command)).toEqual({ decision: "accept" });
  expect(told()).toEqual(["asks"]);
  const changed = agent.asks(turnId, "command-3", command.replace("attachments", "clipboard"));
  await expect.poll(told).toEqual(["asks", "asks"]);
  connection.answer(keyOf(messages), "deny");
  expect(await changed).toEqual({ decision: "cancel" });
});
