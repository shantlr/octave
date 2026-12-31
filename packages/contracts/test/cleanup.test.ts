import { expect, test } from "vitest";
import { InvalidCommandError, overrideCleanup, parseCommand } from "../src/index.ts";

const save = { type: "cleanup.save", kind: "branches", wait: "30d" };
const include = { type: "cleanup.include-dropped", isIncluded: false };
const update = { type: "project.update", projectId: "p", name: "Shop", color: "#6d5bd0", agentOverride: null };

test("reads the waiting times that a window may save", () => {
  for (const command of [save, include, update, { ...update, cleanup: {} }, { ...update, cleanup: { discussions: "never" } }]) expect(parseCommand(command)).toEqual(command);
});

test.each([
  ["a time that is not offered", { ...save, wait: "1h" }],
  ["an unknown kind", { ...save, kind: "remotes" }],
  ["another field", { ...save, projectId: "p" }],
  ["a choice that is neither on nor off", { ...include, isIncluded: "no" }],
  ["a choice about dropped work with another field", { ...include, projectId: "p" }],
  ["a project with an unknown time", { ...update, cleanup: { branches: null } }],
  ["a project with an unknown kind", { ...update, cleanup: { remotes: "7d" } }],
])("refuses %s", (_name, command) => {
  expect(() => parseCommand(command)).toThrow(InvalidCommandError);
});

test("a project that goes back to the global choice looks as if it never had one of its own", () => {
  const branches = overrideCleanup(undefined, "branches", "never");
  expect(branches).toEqual({ branches: "never" });
  const both = overrideCleanup(branches, "discussions", "7d");
  expect(JSON.stringify(both)).toBe('{"discussions":"7d","branches":"never"}');
  expect(overrideCleanup(overrideCleanup(both, "discussions", null), "branches", null)).toBeUndefined();
});
