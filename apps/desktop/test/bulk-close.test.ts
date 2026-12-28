import { expect, test } from "vitest";
import { planBulkClose } from "../src/renderer/bulk-close.ts";
import { discussion } from "./sample-workspace.ts";

const parents = new Map([["a1", "a"], ["a2", "a"], ["b1", "b"], ["old", "a"]]);
const discussions = ["a", "a1", "a2", "b", "b1", "c"].map(id => discussion(id)).concat(discussion("old", { closedAt: "2026-01-01" }));
const all = new Set(discussions.map(({ id }) => id));
function plan(selected: string[], { busy = [] as string[], checked = all as ReadonlySet<string> } = {}) {
  const status = { workspace: { discussions }, parents, busy: new Set(busy) };
  const { families, included, total, runningSessions, runningChildren, keepsFamilies, selectedCount } = planBulkClose(status, new Set(selected), checked);
  const ids = (items: { id: string }[]) => items.map(({ id }) => id);
  return { closes: [...families.map(({ session }) => session.id), ...included].sort(), total, running: ids([...runningSessions, ...runningChildren]), keepsFamilies, selectedCount };
}

test("open children go with their selected parent, and closed ones are left out", () => {
  expect(plan(["a", "c"])).toEqual({ closes: ["a", "a1", "a2", "c"], total: 4, running: [], keepsFamilies: false, selectedCount: 4 });
  expect(plan(["a", "c"], { checked: new Set(["a2"]) })).toMatchObject({ closes: ["a", "a2", "c"], total: 3 });
});

test("a selected child counts once and never takes its parent or siblings along", () => {
  expect(plan(["a", "a1"])).toMatchObject({ closes: ["a", "a1", "a2"], total: 3, selectedCount: 3 });
  expect(plan(["a1", "b1"])).toMatchObject({ closes: ["a1", "b1"], total: 2, selectedCount: 2 });
});

test("children of a selected parent can be left out, also when one was picked first", () => {
  expect(plan(["a"])).toMatchObject({ selectedCount: 3, total: 3 });
  expect(plan(["a", "a1"], { checked: new Set() })).toMatchObject({ closes: ["a"], total: 1, selectedCount: 3 });
  expect(plan(["a", "a1"], { checked: new Set(["a2"]) })).toMatchObject({ closes: ["a", "a2"], total: 2 });
});

test("running sessions stay open, and a running parent keeps its children", () => {
  expect(plan(["a", "b"], { busy: ["a1"] })).toEqual({ closes: ["a", "a2", "b", "b1"], total: 4, running: ["a1"], keepsFamilies: false, selectedCount: 5 });
  expect(plan(["a", "b"], { busy: ["a"] })).toEqual({ closes: ["b", "b1"], total: 2, running: ["a"], keepsFamilies: true, selectedCount: 5 });
  expect(plan(["a", "b1"], { busy: ["a", "b1"] })).toMatchObject({ closes: [], total: 0, running: ["a", "b1"] });
});
