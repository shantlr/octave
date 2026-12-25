import type { ClientContext } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { expect, test } from "vitest";
import { Steering } from "../../src/steering.ts";

// Orders that the pinned adapter of Codex does not produce today, but that nothing in its extension forbids.

function codex() {
  const verdicts: string[] = [];
  const answers: ((outcome: string) => void)[] = [];
  const agent = { request: () => new Promise((resolve) => answers.push((outcome) => resolve({ outcome }))) } as unknown as ClientContext;
  const steering = new Steering("extension", (id, verdict) => verdicts.push(`${id} ${verdict}`));
  steering.isAnnounced = true;
  return { steering, verdicts, answers, send: () => steering.send(agent, "session"), repeat: (messageId: string, text: string) => steering.repeated({ messageId, content: { type: "text", text } }) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("accepted only after the end of the turn: the message comes back", async () => {
  const { steering, verdicts, answers, send } = codex();
  steering.add("B", "B");
  send();
  steering.turnEnded();
  expect(verdicts).toEqual([]);
  answers[0]!("injected");
  await settle();
  expect(verdicts).toEqual(["B returned"]);
});

test("a message that is repeated twice is no receipt for the next one with the same text", async () => {
  const { steering, verdicts, answers, send, repeat } = codex();
  steering.add("B", "same");
  steering.add("C", "same");
  send();
  // The repetition can also come before the answer.
  repeat("one", "same");
  send();
  repeat("one", "same");
  repeat("two", "other");
  answers[0]!("injected");
  answers[1]!("injected");
  await settle();
  expect(verdicts).toEqual(["B read"]);
  repeat("three", "same");
  expect(verdicts).toEqual(["B read", "C read"]);
});
