import { expect, test } from "vitest";
import { choicesFor, InvalidCommandError, parseCommand, readCodeComments, renderCodeComment, type CodeComment } from "../src/index.ts";

const launch = {
  type: "implementation.launch",
  launchId: "launch-1",
  source: { type: "goal", goal: "Fix it", discussionId: null },
  repositoryId: "repository-1",
  baseRef: "refs/heads/feature/one",
  base: "a".repeat(40),
  selection: { backendId: "codex", modelId: null, thinkingId: null },
  setupCommand: "pnpm install",
} as const;

test("a launch arrives as it was sent, and an empty setup is none", () => {
  expect(parseCommand(launch)).toEqual(launch);
  expect(parseCommand({ ...launch, setupCommand: "  " })).toMatchObject({ setupCommand: null });
  const brief = { ...launch, source: { type: "brief", revisionId: "brief-1" } };
  expect(parseCommand(brief)).toEqual(brief);
});

test.each([
  { baseRef: "main" },
  { baseRef: "refs/heads/a b" },
  { baseRef: "refs/tags/v1" },
  { base: "abc" },
  { source: { type: "goal", goal: " ", discussionId: null } },
  { source: { type: "goal", goal: "x".repeat(4001), discussionId: null } },
  { source: { type: "brief", revisionId: "r", goal: "more" } },
  { setupCommand: "one\ntwo" },
  { selection: null },
  // A window never says where the files are.
  { path: "/etc" },
])("a launch with %j is refused", (change) => {
  expect(() => parseCommand({ ...launch, ...change })).toThrow(InvalidCommandError);
});

test("only known choices get through, and each state offers its own", () => {
  const decide = { type: "implementation.decide", implementationId: "i", choice: "continue" };
  expect(parseCommand(decide)).toEqual(decide);
  expect(() => parseCommand({ ...decide, choice: "cleanup" })).toThrow(InvalidCommandError);
  expect(choicesFor({ status: "started", issue: null })).toEqual([]);
  expect(choicesFor({ status: "preparing", issue: null })).toEqual([]);
  expect(choicesFor({ status: "setup-uncertain", issue: null })).toEqual(["retry-setup", "skip-setup"]);
  expect(choicesFor({ status: "started", issue: { code: "never-heard-of", message: "" } })).toEqual(["continue"]);
});

test("a sent comment names the base next to HEAD, and older ones without it are still read", () => {
  const comment: CodeComment = { id: "c", discussionId: "d", repositoryId: "r", repositoryName: "shop", path: "a.ts", side: "current", start: 1, end: 1, excerpt: "one", revision: { head: "b".repeat(40), version: "v".repeat(12) }, text: "Why?", isAdded: true };
  const older = renderCodeComment(comment);
  const newer = renderCodeComment({ ...comment, revision: { ...comment.revision, base: "c".repeat(40) } });
  expect(older).not.toContain("base");
  expect(newer).toContain(`base ${"c".repeat(10)}`);
  for (const text of [older, newer]) expect(readCodeComments(text)?.comments).toMatchObject([{ path: "a.ts" }]);
});

test("only a clear yes or no drops work", () => {
  const command = { type: "implementation.drop", implementationId: "i", isDropped: true };
  expect(parseCommand(command)).toEqual(command);
  for (const wrong of [{ ...command, isDropped: "yes" }, { type: command.type, implementationId: "i" }, { ...command, reason: "merged" }]) expect(() => parseCommand(wrong)).toThrow(InvalidCommandError);
});
