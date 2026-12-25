import { expect, test } from "vitest";
import { buildRows, countChanges, foldRows, matchLines, rangeBetween, type Gap, type Row } from "../src/renderer/review/diff.ts";

const lines = (text: string) => text.split(" ").filter((line) => line !== "");
const show = (rows: readonly (Row | Gap)[]) => rows.map((row) => (row.kind === "gap" ? `~${row.count}` : `${{ same: " ", old: "-", new: "+", pair: "|" }[row.kind]}${row.original ?? "."}:${row.current ?? "."}`));

test("matched lines are the same, rise on both sides, and are as many as possible in small texts", () => {
  let seed = 7;
  const random = (count: number) => (seed = (seed * 48271) % 2147483647) % count;
  const longest = (a: string[], b: string[]) => {
    const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
    a.forEach((line, i) => b.forEach((other, j) => (table[i + 1]![j + 1] = line === other ? table[i]![j]! + 1 : Math.max(table[i]![j + 1]!, table[i + 1]![j]!))));
    return table[a.length]![b.length]!;
  };
  for (let round = 0; round < 500; round += 1) {
    const [a, b] = [0, 0].map(() => Array.from({ length: random(12) }, () => String(random(4)))) as [string[], string[]];
    const matches = [...matchLines(a, b)];
    const found = matches.flatMap((to, from) => (to === -1 ? [] : [[from, to] as const]));
    for (const [from, to] of found) expect(a[from]).toBe(b[to]);
    expect(found.every(([, to], index) => index === 0 || to > found[index - 1]![1])).toBe(true);
    // Lines that are there once go first, which can cost a match but never invents one.
    expect(found.length).toBeLessThanOrEqual(longest(a, b));
    if (new Set(a).size < a.length && ![...new Set(a)].some((line) => a.filter((other) => other === line).length === 1)) expect(found.length).toBe(longest(a, b));
  }
});

test("a rewritten long file is compared quickly", () => {
  const long = (name: string) => Array.from({ length: 20_000 }, (_, index) => `${name} ${index % 5000}`);
  const startedAt = performance.now();
  expect(countChanges(buildRows([...long("a"), "end"], [...long("b"), "end"], "unified"))).toEqual({ added: 20_000, removed: 20_000 });
  expect(performance.now() - startedAt).toBeLessThan(2000);
});

test("each view shows the same lines in its own way", () => {
  const [before, after] = [lines("a b c d"), lines("a x y c d e")];
  expect(show(buildRows(before, after, "unified"))).toEqual([" 1:1", "-2:.", "+.:2", "+.:3", " 3:4", " 4:5", "+.:6"]);
  expect(show(buildRows(before, after, "split"))).toEqual([" 1:1", "|2:2", "|.:3", " 3:4", " 4:5", "|.:6"]);
  expect(show(buildRows(before, after, "current"))).toEqual([" .:1", " .:2", " .:3", " .:4", " .:5", " .:6"]);
  for (const view of ["unified", "split"] as const) expect(countChanges(buildRows(before, after, view))).toEqual({ added: 3, removed: 1 });
  // A new file is all new. One whose other side cannot be shown is not marked.
  expect(show(buildRows([], ["a"], "unified"))).toEqual(["+.:1"]);
  expect(show(buildRows(undefined, ["a"], "unified"))).toEqual([" .:1"]);
  expect(show(buildRows(["a"], [], "split"))).toEqual(["|1:."]);
  expect(buildRows([], [], "unified")).toEqual([]);
});

test("lines far from a change are folded, unless they are needed", () => {
  const before = Array.from({ length: 40 }, (_, index) => `line ${index}`);
  const rows = buildRows(before, before.with(20, "changed"), "unified");
  expect(show(foldRows(rows, () => false, new Set()))).toEqual(["~16", " 17:17", " 18:18", " 19:19", " 20:20", "-21:.", "+.:21", " 22:22", " 23:23", " 24:24", " 25:25", "~15"]);
  expect(foldRows(rows, () => false, new Set(["17", "end"]))).toEqual(rows);
  const kept = foldRows(rows, ({ current }) => current === 5, new Set());
  expect(kept.some((row) => row.kind !== "gap" && row.current === 5)).toBe(true);
  expect(kept.filter(({ kind }) => kind === "gap")).toMatchObject([{ count: 7 }, { count: 15 }]);
});

test("a side that was compared with nothing is not folded", () => {
  const long = Array.from({ length: 50 }, (_, index) => `line ${index}`);
  for (const rows of [buildRows(long, undefined, "unified"), buildRows(undefined, long, "split")]) expect(foldRows(rows, () => false, new Set())).toEqual(rows);
});

test("a range stays on one side", () => {
  const rows = buildRows(lines("a b c d"), lines("a x y c d"), "unified");
  // same 1, old 2, new 2, new 3, same 3:4, same 4:5
  expect(rangeBetween(rows, 2, 4)).toEqual({ side: "current", start: 2, end: 4 });
  expect(rangeBetween(rows, 4, 2)).toEqual({ side: "current", start: 2, end: 4 });
  expect(rangeBetween(rows, 1, 4)).toEqual({ side: "original", start: 2, end: 3 });
  expect(rangeBetween(rows, 0, 1)).toEqual({ side: "original", start: 1, end: 2 });
  expect(rangeBetween(rows, 0, 3)).toEqual({ side: "current", start: 1, end: 3 });
  expect(rangeBetween(rows, 2, 1)).toEqual({ side: "current", start: 2, end: 2 });
  const split = buildRows(lines("a b"), lines("a b c"), "split");
  expect(rangeBetween(split, 0, 2, "original")).toEqual({ side: "original", start: 1, end: 2 });
  expect(rangeBetween(split, 2, 2, "original")).toBeUndefined();
});
