import { expect, test } from "vitest";
import type { UsagePoint } from "@octave/contracts";
import { chart, identify, intervals, rank } from "../src/renderer/usage-data.ts";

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
  for (const cost of [false, true]) {
    const data = chart(rows, intervals(today, "30 days", 0), "project", cost);
    expect(data.groups.map(group => group.label)).toEqual(ids.map(id => id || "No primary project"));
    expect(data.total.value).toBe(ids.length * (cost ? 3 : 10));
    for (const bar of data.bars) expect(bar.segments.reduce((sum, s) => sum + s.value, 0)).toBe(bar.total.value);
  }
});

test("year to date caps leap day and uses full calendar months in older periods", () => {
  const months = intervals(today, "1 year", 0);
  expect(months[0]?.start).toBe(Date.UTC(2023, 2, 1));
  expect(months.at(-1)).toMatchObject({ partial: true, days: 29, prior: Date.UTC(2023, 1, 1), priorEnd: Date.UTC(2023, 2, 1) });
  expect(chart([], months, "agent", false).days).toBe(366);
  const mid = intervals(Date.UTC(2025, 1, 13), "1 year", 0);
  expect(mid.at(-1)).toMatchObject({ days: 13, priorEnd: Date.UTC(2024, 1, 14) });
  expect(intervals(Date.UTC(2025, 1, 13), "1 year", 1).at(-1)).toMatchObject({ days: 29, partial: false });
  for (const p of ["7 days", "30 days", "12 weeks"] as const) {
    const dates = intervals(today, p, 0);
    expect(dates.at(-1)?.priorEnd).toBe(dates[0]?.start);
    expect(dates[0]?.prior).toBe(intervals(today, p, 1)[0]?.start);
  }
});

test("midpoints rank priced sessions and missing prices leave token rankings intact", () => {
  const points: UsagePoint[] = [
    point("a"), { ...point("b"), apiEquivalent: { status: "partial", price: { lowUsd: 4, highUsd: 4 } } },
    { ...point("c", 100), apiEquivalent: { status: "unknown" } },
  ];
  const rows = identify(points, { projects: [], discussions: [], catalog: { backends: [] }, implementations: [] });
  const dates = intervals(today, "1 year", 0);
  expect(chart(rows, dates, "type", true).total).toMatchObject({ value: 7, low: 5, high: 9, partial: true });
  expect(chart(rows, dates, "agent", false).total).toMatchObject({ value: 120, partial: false });
  expect(rank(rows, true).map(r => r.id)).toEqual(["b", "a", "c"]);
  expect(rank(rows, false)[0]?.id).toBe("c");
});
