import { expect, test } from "vitest";
import { layoutGraph, traceBranch, type GraphLayout } from "../src/renderer/commits/graph-layout.ts";

type Row = [hash: string, ...parents: string[]];
const commits = (...rows: Row[]) => rows.map(([hash, ...parents]) => ({ hash, parents }));
const branch = (name: string, tip: string) => ({ ref: `refs/${name}`, tip, isDefault: name === "main", isRemote: name.startsWith("origin/") });
const laneOf = (layout: GraphLayout, hash: string) => layout.nodes.get(hash)!.lane;

/** From what is drawn, not from what the layout believes. Also finds lines that share a place without belonging together. */
function problems({ lines, nodes }: GraphLayout, rows: { hash: string }[]) {
  const place = (line: GraphLayout["lines"][number], gap: number) => [gap === line.from ? line.fromLane : line.lane, gap === line.to - 1 ? line.toLane : line.lane] as const;
  let crossings = 0;
  const overlaps: string[] = [];
  for (let gap = 0; gap < rows.length; gap += 1) {
    const here = lines.filter(({ from, to }) => from <= gap && gap < to);
    here.forEach((one, index) => {
      for (const other of here.slice(index + 1)) {
        const [a, b] = [place(one, gap), place(other, gap)];
        if ((a[0] - b[0]) * (a[1] - b[1]) < 0) crossings += 1;
        if (a[0] === b[0] && a[1] === b[1]) overlaps.push(`${one.child}-${one.parent} on ${other.child}-${other.parent}`);
      }
    });
    // A line may pass a commit only when it starts or ends there.
    for (const line of here) if (gap > line.from && nodes.get(rows[gap]!.hash)!.lane === line.lane) overlaps.push(`${line.child}-${line.parent} through ${rows[gap]!.hash}`);
  }
  return { crossings, overlaps };
}

const clean = { crossings: 0, overlaps: [] };
const main = [["merge", "summary", "keys"], ["keys", "icons"], ["icons", "fold"], ["fold", "group"], ["summary", "group"], ["group", "start"], ["start"]] satisfies Row[];
const example = commits(["width", "merge"], ["removal", "summary"], ...main);
const branches = [branch("main", "width"), branch("cleanup", "removal"), branch("sidebar", "keys")];

test("cleanup and sidebar stand on different sides of main and cross nothing", () => {
  const layout = layoutGraph(example, branches);
  expect(problems(layout, example)).toEqual(clean);
  expect(layout.lanes).toBe(3);
  expect(["removal", "width", "merge", "start", "keys", "fold"].map((hash) => laneOf(layout, hash))).toEqual([0, 1, 1, 1, 2, 2]);
  const lines = layout.lines.filter(({ child }) => child === "merge");
  expect(lines.map(({ parent, isFirstParent }) => [parent, isFirstParent])).toEqual([["summary", true], ["keys", false]]);
});

test("a remote tip that a fetch brings gets a place, and the rest stays where it was", () => {
  const before = layoutGraph(example, [...branches, branch("origin/main", "merge")]);
  const fetched = [...commits(["notes", "merge"]), ...example];
  const after = layoutGraph(fetched, [...branches, branch("origin/main", "notes")]);
  expect(problems(after, fetched)).toEqual(clean);
  expect(after.lanes).toBe(3);
  expect(laneOf(after, "notes")).toBe(2);
  for (const { hash } of example) expect(after.nodes.get(hash)).toEqual(before.nodes.get(hash));
});

test("work ahead of main continues its line", () => {
  const rows = commits(["b", "a"], ["a", "tip"], ["tip", "old"], ["old"]);
  const layout = layoutGraph(rows, [branch("main", "tip"), branch("next", "b"), branch("first", "a")]);
  expect(layout.lanes).toBe(1);
  expect(layout.nodes.get("b")!.color).not.toBe(layout.nodes.get("tip")!.color);
});

test("main merged into a branch, a branch merged twice, and three parents never hide a line behind another", () => {
  const rows = commits(["m3", "m2", "f3", "x"], ["f3", "f2", "m1"], ["m2", "m1", "f1"], ["x", "m0"], ["f2", "f1"], ["m1", "m0"], ["f1", "m0"], ["m0"]);
  const layout = layoutGraph(rows, [branch("main", "m3"), branch("feature", "f3")]);
  expect(problems(layout, rows).overlaps).toEqual([]);
  expect(layout.lines).toHaveLength(rows.reduce((sum, { parents }) => sum + parents.length, 0));
});

test("parents that are not loaded leave their lines open to the end", () => {
  const rows = commits(["merge", "a", "gone"], ["side", "older"], ["a", "oldest"]);
  const layout = layoutGraph(rows, [branch("main", "merge"), branch("side", "side")]);
  expect(layout.lines.map(({ to }) => to).sort()).toEqual([2, 3, 3, 3]);
  expect(problems(layout, rows).overlaps).toEqual([]);
});

test("the branch of the filter is in the middle, and nothing gives nothing", () => {
  const rows = example.filter(({ hash }) => ["removal", "summary", "group", "start"].includes(hash));
  expect(layoutGraph(rows, branches, "refs/cleanup").lanes).toBe(1);
  expect(layoutGraph([], branches)).toEqual({ nodes: new Map(), lines: [], lanes: 0 });
});

test("any history keeps its lines apart, and a long one is quick", () => {
  let seed = 7;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const history = (count: number) => {
    const rows = Array.from({ length: count }, (_, row) => {
      const older = (reach: number) => Math.min(count - 1, row + 1 + random(reach));
      return row === count - 1 ? [`${row}`] : [`${row}`, `${older(6)}`, ...(random(4) === 0 ? [`${older(12)}`] : [])];
    }) as Row[];
    const named = Array.from({ length: 12 }, (_, index) => branch(index % 3 === 0 ? `origin/${index}` : `b${index}`, `${random(count)}`));
    return { rows: commits(...rows), named: [branch("main", "0"), ...named] };
  };
  for (let round = 0; round < 60; round += 1) {
    const { rows, named } = history(40);
    const layout = layoutGraph(rows, named);
    expect(problems(layout, rows).overlaps).toEqual([]);
    expect(layout.nodes.size).toBe(rows.length);
    expect(Math.max(...layout.lines.flatMap(({ fromLane, lane, toLane }) => [fromLane, lane, toLane]))).toBeLessThan(layout.lanes);
  }
  const { rows, named } = history(3000);
  const start = performance.now();
  layoutGraph(rows, named);
  expect(performance.now() - start).toBeLessThan(5000);
});

test("a trace follows every parent, and knows the branch itself", () => {
  const { direct, reached } = traceBranch(example, "width");
  expect([...direct]).toEqual(["width", "merge", "summary", "group", "start"]);
  expect(reached.has("fold")).toBe(true);
  expect(reached.has("removal")).toBe(false);
  expect(reached.size).toBe(8);
});
