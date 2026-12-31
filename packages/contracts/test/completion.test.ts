import { expect, test } from "vitest";
import { choicesFor, InvalidCommandError, parseCommand, type Completion } from "../src/index.ts";

const merge = { type: "completion.merge", discussionId: "discussion-1", operationId: "merge-1", token: "abc", removesCheckout: true };
const save = { type: "delivery.save", repositoryId: "repository-1", delivery: { mode: "local", targetRef: "refs/heads/develop", removesCheckout: false, method: "squash" } };

test("reads what a window may ask for", () => {
  for (const command of [merge, { ...merge, message: "feat: add a price\n\nAlso the old one." }, save, { type: "completion.message", discussionId: "discussion-1", token: "abc", isRefresh: true }, { type: "completion.clean-up", discussionId: "discussion-1" }, { type: "completion.look", discussionId: "discussion-1" }, { type: "completion.restore", discussionId: "discussion-1" }, { type: "completion.choose-target", discussionId: "discussion-1", targetRef: "refs/heads/feature/a" }]) expect(parseCommand(command)).toEqual(command);
});

test.each([
  ["a folder that a window names", { ...merge, path: "/tmp" }],
  ["a merge without an approval", { ...merge, token: undefined }],
  ["a consent that is not one", { ...merge, removesCheckout: "yes" }],
  ["a message that is too long", { ...merge, message: "x".repeat(20_001) }],
  ["an unknown method", { ...save, delivery: { ...save.delivery, method: "rebase" } }],
  ["a short name of a branch", { type: "completion.choose-target", discussionId: "discussion-1", targetRef: "main" }],
  ["a remote branch", { ...save, delivery: { ...save.delivery, targetRef: "refs/remotes/origin/main" } }],
  ["an unknown way", { ...save, delivery: { ...save.delivery, mode: "push" } }],
])("refuses %s", (_name, command) => {
  expect(() => parseCommand(command)).toThrow(InvalidCommandError);
});

test("merged work offers nothing for its checkout any more", () => {
  const issue = { code: "checkout-missing", message: "" };
  expect(choicesFor({ status: "started", issue })).not.toEqual([]);
  expect(choicesFor({ status: "started", issue, completion: {} as Completion })).toEqual([]);
});
