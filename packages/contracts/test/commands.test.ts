import { expect, test } from "vitest";
import { InvalidCommandError, maxMessageLength, parseCommand } from "../src/index.ts";

test("valid commands pass unchanged", () => {
  const commands = [
    { type: "workspace.get" },
    { type: "draft.save", discussionId: "d", text: "" },
    { type: "message.submit", discussionId: "d", submissionId: "s", text: "Hello", selection: { backendId: "b", modelId: null, thinkingId: "high" } },
    { type: "run.cancel", runId: "r" },
    { type: "usage.get", runId: "r" },
    { type: "request.answer", runId: "r", requestId: "q", decision: "deny" },
    { type: "link.open", address: "https://example.com/a?b=c#d" },
    { type: "link.open", address: "mailto:a@example.com" },
    { type: "idea.save", ideaId: "i", projectId: "p", text: "", source: { discussionId: "d", entryId: null, quote: "", start: null } },
    { type: "idea.start", discussionId: "d", projectId: "p", ideaIds: ["b", "a"] },
    { type: "suggestion.save", projectId: "p", items: [{ suggestionId: "s", ideaId: "i" }] },
    { type: "ideas.resize", width: 300 },
  ];
  for (const command of commands) expect(parseCommand(command)).toEqual(command);
});

test.each(["file:///Applications/Calculator.app", "javascript:alert(1)", "data:text/html,x", "vscode://file/x", "smb://host/share", "/etc/hosts", "example.com", "", 1, null, `https://example.com/${"a".repeat(8000)}`])("only web and mail addresses can be opened, not %s", (address) => {
  expect(() => parseCommand({ type: "link.open", address })).toThrow(InvalidCommandError);
});

test("text loses characters that the database cannot return", () => {
  expect(parseCommand({ type: "draft.save", discussionId: "d", text: "a\0b" })).toEqual({ type: "draft.save", discussionId: "d", text: "ab" });
});

test.each([
  null,
  "workspace.get",
  [],
  {},
  { type: "database.query", sql: "SELECT 1" },
  { type: "workspace.get", path: "/" },
  { type: "draft.save", discussionId: "d" },
  { type: "draft.save", discussionId: "", text: "x" },
  { type: "draft.save", discussionId: "x".repeat(201), text: "x" },
  { type: "draft.save", discussionId: "d", text: "x".repeat(maxMessageLength + 1) },
  { type: "message.submit", discussionId: "d", submissionId: "s", text: "  ", selection: { backendId: "b", modelId: null, thinkingId: null } },
  { type: "message.submit", discussionId: "d", submissionId: "s", text: "Hello" },
  { type: "message.submit", discussionId: "d", submissionId: "s", text: "Hello", selection: { backendId: "b", modelId: null } },
  { type: "request.answer", runId: "r", requestId: "q", decision: "always" },
  { type: "draft.save", discussionId: "d\0", text: "" },
  { type: "usage.get" },
  { type: "usage.get", runId: "r", scope: "everything" },
  { type: "sidebar.resize", width: 199 },
  { type: "sidebar.resize", width: 250.5 },
  { type: "idea.save", ideaId: "i", projectId: "p", text: "x" },
  { type: "idea.save", ideaId: "i", projectId: "p", text: "x", source: { discussionId: "d", entryId: null, quote: "", start: -1 } },
  { type: "idea.start", discussionId: "d", projectId: "p", ideaIds: [] },
  { type: "suggestion.save", projectId: "p", items: [{ suggestionId: "s", ideaId: "i" }, { suggestionId: "t", ideaId: "i" }] },
  { type: "ideas.resize", width: 1000 },
])("invalid command %# is refused", (command) => {
  expect(() => parseCommand(command)).toThrow(InvalidCommandError);
});
