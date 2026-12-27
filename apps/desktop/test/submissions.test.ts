import { expect, test } from "vitest";
import { forgetSubmission, sendDraft } from "../src/renderer/submissions.ts";

const refused = { status: "rejected", reason: "run-active" } as const;

async function retryId(discussionId: string, text: string) {
  let used = "";
  await sendDraft(discussionId, text, async (id) => {
    used = id;
    return refused;
  });
  return used;
}

test("a lost answer keeps the ID across a discussion switch and temporary refusals", async () => {
  const id = await retryId("a", "Hello");
  await expect(sendDraft("a", "Hello", async () => { throw new Error("lost"); })).rejects.toThrow("lost");
  expect(await retryId("b", "Hello")).not.toBe(id);
  expect(await retryId("a", "Hello")).toBe(id);
  const changed = await retryId("a", "Hello!");
  expect(changed).not.toBe(id);
  forgetSubmission("a", changed);
  expect(await retryId("a", "Hello!")).not.toBe(changed);
});

test.each([
  { status: "accepted", duplicate: false },
  { status: "accepted", duplicate: true },
  { status: "rejected", reason: "submission-conflict" },
] as const)("a final answer releases only its own ID: %j", async (result) => {
  const discussion = crypto.randomUUID();
  const answer = Promise.withResolvers<typeof result>();
  const first = sendDraft(discussion, "First", () => answer.promise);
  const secondId = await retryId(discussion, "Second");
  answer.resolve(result);
  await first;
  expect(await retryId(discussion, "Second")).toBe(secondId);
  await sendDraft(discussion, "Second", async () => result);
  expect(await retryId(discussion, "Second")).not.toBe(secondId);
});
