import { expect, test } from "vitest";
import { brainstormOf, isSelected, toggleSelected } from "../src/renderer/session-families.ts";

// "deep" started from an implementation, and "fix" has no brainstorm.
const parents = new Map([["a1", "a"], ["a2", "a"], ["deep", "a1"], ["fix", null]]);
const toggle = (id: string, selected: string[]) => [...toggleSelected(id, new Set(selected), parents)].sort();

test("only the sessions directly below a brainstorm belong to it", () => {
  expect(["a", "a1", "deep", "fix"].map(id => brainstormOf(id, parents))).toEqual([undefined, "a", undefined, undefined]);
  expect(["a", "a1", "a2", "deep", "fix"].filter(id => isSelected(id, new Set(["a"]), parents))).toEqual(["a", "a1", "a2"]);
  expect(["a", "a1", "a2"].filter(id => isSelected(id, new Set(["a1"]), parents))).toEqual(["a1"]);
});

test("any session of a selected family deselects all of it", () => {
  expect(toggle("a", ["a", "b"])).toEqual(["b"]);
  expect(toggle("a1", ["a", "b"])).toEqual(["b"]);
  expect(toggle("a", ["a", "a2", "b"])).toEqual(["b"]);
});

test("an implementation session without its brainstorm is selected on its own", () => {
  expect(toggle("a1", [])).toEqual(["a1"]);
  expect(toggle("a1", ["a1", "a2"])).toEqual(["a2"]);
  expect(toggle("a", ["a1"])).toEqual(["a", "a1"]);
});
