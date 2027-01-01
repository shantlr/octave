import { expect, test } from "vitest";
import { sidebarTree } from "../src/renderer/brief/sidebar-tree.ts";
import type { BriefProgress } from "../src/renderer/brief/progress.ts";
import { discussion } from "./sample-workspace.ts";

const draft = (id: string, ...requires: string[]): BriefProgress => ({ id, title: id, requires, state: "Draft" });

test("starting a chain keeps its pane order, sibling rails and independent work", () => {
  const plan = [draft("base"), draft("left", "base"), draft("right", "base"), draft("both", "right", "left"), draft("end", "both"), draft("other")];
  const before = sidebarTree([], plan, plan);
  expect(before.map(row => row.depth)).toEqual([0, 1, 1, 1, 1, 0]);
  expect(before.map(row => row.last)).toEqual([false, false, true, true, true, true]);
  expect(before.map(row => row.rails)).toEqual([[], [0], [0], [0], [0], []]);

  const started = plan.map((brief, index): BriefProgress => index < 3 ? { ...brief, state: index ? "Implementing" : "Merged", sessionId: String(index) } : brief);
  const after = sidebarTree(["2", "extra", "1", "0"].map(id => discussion(id)), started, started.slice(3));
  expect(after.map(row => row.session?.id ?? row.brief?.id)).toEqual(["0", "1", "2", "both", "end", "other", "extra"]);
  expect(after.slice(0, 6).map(row => row.depth)).toEqual(before.map(row => row.depth));
});

test("a straight run inside a fork keeps the sibling rail in the parent column", () => {
  const plan = [draft("a"), draft("b", "a"), draft("d", "b"), draft("e", "d"), draft("c", "a")];
  const rows = sidebarTree([], plan, plan);
  expect(rows.map(row => row.depth)).toEqual([0, 1, 1, 1, 1]);
  expect(rows.map(row => row.straight)).toEqual([false, false, true, true, false]);
  expect(rows.map(row => row.rails)).toEqual([[], [], [1], [1], []]);
});

test("hidden sessions are not replaced with guessed parents, and missing plans retain navigation", () => {
  const plan: BriefProgress[] = [draft("base"), { ...draft("closed", "base"), sessionId: "hidden", state: "Merged" }, draft("child", "base", "closed")];
  expect(sidebarTree([], plan, []).map(row => row.depth)).toEqual([0, 0]);
  const fallback = sidebarTree([discussion("older"), discussion("newer")], [], [draft("remaining")]);
  expect(fallback.map(row => row.session?.id ?? row.brief?.id)).toEqual(["older", "newer", "remaining"]);
});

test("returning to a parallel branch never joins the preceding sibling", () => {
  const plan = [draft("base"), draft("left", "base"), draft("right", "base"), draft("child", "left")];
  const rows = sidebarTree([], plan, plan);
  expect(rows[2]?.children).toBe(false);
  expect(rows[3]).toMatchObject({ depth: 2, detached: true, description: "Requires left" });
});
