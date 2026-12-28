import { expect, test } from "vitest";
import { choicesFor, parseCommand, type Completion } from "../src/index.ts";

const merge = { type: "completion.merge", discussionId: "discussion-1", operationId: "merge-1", token: "abc", removesCheckout: true };
const save = { type: "delivery.save", repositoryId: "repository-1", delivery: { mode: "local", targetRef: "refs/heads/develop", removesCheckout: false } };

test("reads what a window may ask for", () => {
  for (const command of [merge, save, { type: "completion.clean-up", discussionId: "discussion-1" }, { type: "completion.look", discussionId: "discussion-1" }, { type: "completion.restore", discussionId: "discussion-1" }, { type: "completion.choose-target", discussionId: "discussion-1", targetRef: "refs/heads/feature/a" }]) expect(parseCommand(command)).toEqual(command);
});

test.each([
  ["a folder that a window names", { ...merge, path: "/tmp" }],
  ["a merge without an approval", { ...merge, token: undefined }],
  ["a consent that is not one", { ...merge, removesCheckout: "yes" }],
  ["a short name of a branch", { type: "completion.choose-target", discussionId: "discussion-1", targetRef: "main" }],
  ["a remote branch", { ...save, delivery: { ...save.delivery, targetRef: "refs/remotes/origin/main" } }],
  ["an unknown way", { ...save, delivery: { ...save.delivery, mode: "push" } }],
])("refuses %s", (_name, command) => {
  expect(() => parseCommand(command)).toThrow();
});

test("merged work offers nothing for its checkout any more", () => {
  const issue = { code: "checkout-missing", message: "" };
  expect(choicesFor({ status: "started", issue })).not.toEqual([]);
  expect(choicesFor({ status: "started", issue, completion: {} as Completion })).toEqual([]);
});
