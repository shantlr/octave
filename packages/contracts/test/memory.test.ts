import { expect, test } from "vitest";
import { InvalidCommandError, maxKnowledgeLength, parseCommand } from "../src/index.ts";

const ref = { id: "item", revision: 2 };
const edit = { type: "memory.edit", discussionId: "d", version: "v1", ref, edit: { action: "exclude" } };

test("knowledge commands keep their shape", () => {
  for (const command of [edit, { ...edit, edit: { action: "correct", text: "New words" } }, { type: "memory.preview", discussionId: "d", text: "", agent: null }, { type: "memory.source", discussionId: "d", ref }, { type: "memory.past", discussionId: "d", runId: "r" }, { type: "memory.replies", discussionId: "d" }]) expect(parseCommand(command)).toEqual(command);
  expect(parseCommand({ ...edit, edit: { action: "correct", text: "  New words " } })).toMatchObject({ edit: { text: "New words" } });
});

test.each([
  ["another scope", { ...edit, scope: "personal" }],
  ["a session", { type: "memory.preview", discussionId: "d", text: "", agent: null, sessionId: "s" }],
  ["an unknown action", { ...edit, edit: { action: "delete" } }],
  ["words without a correction", { ...edit, edit: { action: "exclude", text: "x" } }],
  ["an empty correction", { ...edit, edit: { action: "correct", text: " " } }],
  ["a long correction", { ...edit, edit: { action: "correct", text: "x".repeat(maxKnowledgeLength + 1) } }],
  ["a revision that is no number", { ...edit, ref: { id: "item", revision: "2" } }],
])("%s is refused", (_, command) => {
  expect(() => parseCommand(command)).toThrow(InvalidCommandError);
});
