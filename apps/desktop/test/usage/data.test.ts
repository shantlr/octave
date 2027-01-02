import { expect, test } from "vitest";
import type { UsagePoint } from "@octave/contracts";
import { breakdown, chart, compare, identify, intervals, rank, sessionTypes, shareOf, summarize } from "../../src/renderer/usage/data.ts";
import { formatShortTokens, formatShortUsd } from "../../src/renderer/usage-text.ts";

const today = Date.UTC(2024, 1, 29);
const point = (discussionId: string, totalTokens = 10): UsagePoint => ({
  discussionId, backendId: "codex", startedMs: new Date(2024, 1, 29, 12).getTime(),
  report: "complete", totalTokens, input: totalTokens, output: 0, cacheRead: 0, cacheWrite: 0,
  apiEquivalent: { status: "complete", price: { lowUsd: 1, highUsd: 5 } },
});

test.each([["a"], ["a", "b", "c"], ["a", "b", "c", ""]])("project stacks partition live usage starting with %s", (...ids) => {
  const projects = ids.filter(Boolean).map(id => ({ id, name: id, color: "#000000", agentOverride: null }));
  const discussions = ids.map(id => ({
    id, title: id, homeProjectId: id, isTitleProvisional: false, linkedProjectIds: ids.filter(other => other !== id),
    agent: null, closedAt: null,
  }));
  const rows = identify(ids.map(id => point(id)), { projects, discussions, catalog: { backends: [] }, implementations: [] });
  const data = chart(rows, intervals(today, "30 days", 0));
  expect(data.projects.map(project => project.label)).toEqual(ids.map(id => id || "No primary project"));
  expect(data.total).toMatchObject({ tokens: ids.length * 10, cost: ids.length * 3 });
  for (const bar of data.bars) {
    expect(bar.segments.reduce((sum, s) => sum + (s.tokens ?? 0), 0)).toBe(bar.total.tokens ?? 0);
    expect(bar.segments.reduce((sum, s) => sum + s.runs, 0)).toBe(bar.total.runs);
  }
});

test("year to date caps leap day and uses full calendar months in older periods", () => {
  const months = intervals(today, "1 year", 0);
  expect(months[0]?.start).toBe(Date.UTC(2023, 2, 1));
  expect(months.at(-1)).toMatchObject({ partial: true, days: 29, prior: Date.UTC(2023, 1, 1), priorEnd: Date.UTC(2023, 2, 1) });
  expect(chart([], months).days).toBe(366);
  const mid = intervals(Date.UTC(2025, 1, 13), "1 year", 0);
  expect(mid.at(-1)).toMatchObject({ days: 13, priorEnd: Date.UTC(2024, 1, 14) });
  expect(intervals(Date.UTC(2025, 1, 13), "1 year", 1).at(-1)).toMatchObject({ days: 29, partial: false });
  for (const p of ["7 days", "30 days", "12 weeks"] as const) {
    const dates = intervals(today, p, 0);
    expect(dates.at(-1)?.priorEnd).toBe(dates[0]?.start);
    expect(dates[0]?.prior).toBe(intervals(today, p, 1)[0]?.start);
  }
});

test("sessions rank by tokens, then by the midpoint of their price, and a missing price changes nothing", () => {
  const points: UsagePoint[] = [
    point("a"), { ...point("b"), apiEquivalent: { status: "partial", price: { lowUsd: 4, highUsd: 4 } } },
    { ...point("c", 100), apiEquivalent: { status: "unknown" } },
  ];
  const rows = identify(points, { projects: [], discussions: [], catalog: { backends: [] }, implementations: [] });
  const { total } = chart(rows, intervals(today, "1 year", 0));
  expect(total).toMatchObject({ tokens: 120, cost: 7, low: 5, high: 9, isPartial: false, isCostPartial: true });
  expect(rank(rows).map(r => r.id)).toEqual(["c", "b", "a"]);
});

test("experiments stand apart, and every breakdown adds up to the same runs", () => {
  const work = (discussionId: string, experiment: boolean) =>
    ({ discussionId, scope: { type: "quick-fix", title: "", markdown: "", ...(experiment && { experiment: { question: "", revision: 1, requirements: "", started: false, shares: [] } }) } }) as never;
  const discussion = (id: string, homeProjectId: string) => ({ id, title: id, homeProjectId, isTitleProvisional: false, linkedProjectIds: ["b"], agent: null, closedAt: null });
  const rows = identify([point("talk", 20), point("try", 30), { ...point("build", 45), backendId: "claude-code" }, point("build", 5), point("gone", 1)], {
    projects: ["a", "b"].map(id => ({ id, name: id, color: "#000000", agentOverride: null })), catalog: { backends: [] },
    discussions: [discussion("talk", "a"), discussion("try", "a"), discussion("build", "b"), discussion("gone", "removed")],
    implementations: [work("try", true), work("build", false)],
  });
  const data = chart(rows, intervals(today, "7 days", 0));
  const parts = breakdown(data.items, data);
  expect(sessionTypes.map((type, index) => [type, parts.types[index]!.tokens])).toEqual([["Brainstorming", 21], ["Experiment", 30], ["Implementation", 50]]);
  expect(parts.projects.map(({ label, types }) => [label, ...types.map(({ tokens }) => tokens)])).toEqual([["a", 20, 30, null], ["b", null, null, 50], ["Unavailable project", 1, null, null]]);
  expect(parts.agents.map(({ label, total }) => [label, total.tokens])).toEqual([["codex", 56], ["Claude", 45]]);
  for (const list of [parts.types, parts.projects.map(p => p.total), parts.agents.map(a => a.total), parts.projects.flatMap(p => p.types)]) {
    expect(list.reduce((sum, { runs }) => sum + runs, 0)).toBe(5);
    expect(list.reduce((sum, { tokens }) => sum + (tokens ?? 0), 0)).toBe(101);
    expect(list.reduce((sum, { cost }) => sum + (cost ?? 0), 0)).toBe(15);
  }
  // The same rows in the same order for a day without most of them.
  expect(breakdown(rows.filter(({ project }) => project === "b"), data).projects.map(({ label, total }) => [label, total.runs])).toEqual([["a", 0], ["b", 2], ["Unavailable project", 0]]);
});

test("a comparison says why it has no percentage", () => {
  const total = (...points: Partial<UsagePoint>[]) =>
    summarize(identify(points.map(change => ({ ...point("a"), ...change })), { projects: [], discussions: [], catalog: { backends: [] }, implementations: [] }));
  const full = total({ totalTokens: 15 }), base = total({}), none = total();
  expect(compare("tokens", full, base, false)).toBeCloseTo(50);
  expect(compare("cost", full, base, false)).toBe(0);
  expect(compare("tokens", none, base, true)).toBe("No history");
  expect(compare("tokens", full, none, false)).toBe("No history");
  expect(compare("tokens", full, base, true)).toBe("Partial data");
  expect(compare("tokens", full, total({ totalTokens: 0 }), false)).toBe("No baseline");
  const unpriced = total({ apiEquivalent: { status: "unknown" } });
  expect(compare("tokens", unpriced, base, false)).toBe(0);
  expect(compare("cost", unpriced, base, false)).toBe("Partial data");
});

test("unknown, zero and no history stay apart", () => {
  const of = (change: Partial<UsagePoint>) => summarize(identify([{ ...point("a"), ...change }], { projects: [], discussions: [], catalog: { backends: [] }, implementations: [] }));
  const unknown = of({ totalTokens: null, report: "missing", apiEquivalent: { status: "unknown" } });
  const zero = of({ totalTokens: 0, report: "zero", apiEquivalent: { status: "complete", price: { lowUsd: 0, highUsd: 0 } } });
  expect(unknown).toMatchObject({ runs: 1, tokens: null, cost: null, isPartial: true });
  expect(zero).toMatchObject({ runs: 1, tokens: 0, cost: 0, isCostPartial: false });
  expect(summarize([])).toMatchObject({ runs: 0, tokens: null, cost: null });
  for (const whole of [unknown, zero, summarize([])]) expect(shareOf(whole, whole)).toBeNull();
  expect(shareOf(of({ totalTokens: 1 }), of({ totalTokens: 3 }))).toBe(33);
});

test("short amounts fit above a bar", () => {
  expect([0, 950, 12_345, 682_700_000, 999_960_000, 1_255_000_000].map(formatShortTokens)).toEqual(["0", "950", "12.3K", "682.7M", "1.00B", "1.26B"]);
  expect([0, 0.0018, 5, 9.99, 61.65, 1547.4].map(formatShortUsd)).toEqual(["$0", "$0.0018", "$5.00", "$9.99", "$62", "$1,547"]);
});
