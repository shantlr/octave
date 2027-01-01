import type { UsagePoint } from "@octave/contracts";
import type { WorkspaceData } from "./workspace-state.ts";

export const periods = ["7 days", "30 days", "12 weeks", "1 year"] as const;
export type Period = typeof periods[number];
export type Group = "agent" | "project" | "type";
const day = 86400000;

// Represent a local calendar date at UTC midnight so DST never changes a day's weight.
export function calendarDate(ms: number) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

export function intervals(today: number, period: Period, page: number) {
  const annual = period === "1 year";
  const count = annual || period === "12 weeks" ? 12 : period === "7 days" ? 7 : 30;
  const step = period === "12 weeks" ? 7 : 1;
  const date = new Date(today);
  const boundary = (i: number) => annual
    ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1 - (page + 1) * count + i, 1)
    : today + day + (i - (page + 1) * count) * step * day;
  return Array.from({ length: count }, (_, i) => {
    const partial = annual && !page && i === count - 1;
    const start = boundary(i);
    const end = partial ? today + day : boundary(i + 1);
    const prior = boundary(i - count);
    const days = (end - start) / day;
    const priorEnd = Math.min(boundary(i + 1 - count), partial ? prior + days * day : Infinity);
    return { start, end, prior, priorEnd, days, partial };
  });
}

export function identify(points: UsagePoint[], workspace: Pick<WorkspaceData, "discussions" | "projects" | "implementations" | "catalog">) {
  const discussions = new Map(workspace.discussions.map(d => [d.id, d]));
  const projects = new Map(workspace.projects.map(p => [p.id, p.name]));
  const implementations = new Set(workspace.implementations.map(i => i.discussionId));
  const names = new Map(workspace.catalog.backends.map(b => [b.id, b.name]));
  return points.flatMap(point => {
    if (point.startedMs === null) return [];
    const session = discussions.get(point.discussionId);
    const projectId = session?.homeProjectId || null;
    return [{
      ...point, date: calendarDate(point.startedMs), title: session?.title || "Untitled session",
      agent: point.backendId === "claude-code" ? "Claude" : names.get(point.backendId) ?? point.backendId,
      type: implementations.has(point.discussionId) ? "Implementation" : "Discussion",
      projectId, project: projectId ? projects.get(projectId) ?? "Unavailable project" : "No primary project",
    }];
  });
}

type Row = ReturnType<typeof identify>[number];

export function summarize(rows: Row[], cost: boolean) {
  let low = 0, high = 0, tokens = 0, known = 0;
  let partial = false;
  for (const row of rows) {
    const price = row.apiEquivalent;
    if (price && "price" in price) {
      low += price.price.lowUsd;
      high += price.price.highUsd;
    }
    tokens += row.totalTokens ?? 0;
    if (cost ? price && "price" in price : row.totalTokens !== null) known++;
    if (row.report === "partial" || row.report === "missing" || (cost && price?.status !== "complete")) partial = true;
  }
  return { low, high, tokens, value: cost ? (low + high) / 2 : tokens, partial, known, count: rows.length };
}

export function groupKey(row: Row, group: Group) {
  return group === "project" ? row.projectId ?? "" : group === "agent" ? row.backendId : row.type;
}

export function chart(rows: Row[], dates: ReturnType<typeof intervals>, group: Group, cost: boolean) {
  const within = (start: number, end: number) => rows.filter(r => r.date >= start && r.date < end);
  const current = within(dates[0]!.start, dates.at(-1)!.end);
  const groups = Array.from(Map.groupBy(current, row => groupKey(row, group)), ([id, items]) =>
    ({ id, label: items[0]![group], total: summarize(items, cost) }));
  if (group === "agent") groups.sort((a, b) => Number(b.id === "codex") - Number(a.id === "codex"));
  const bars = dates.map(date => {
    const items = within(date.start, date.end);
    const stacks = Map.groupBy(items, row => groupKey(row, group));
    return {
      ...date, items, total: summarize(items, cost), previous: summarize(within(date.prior, date.priorEnd), cost),
      segments: groups.map(g => summarize(stacks.get(g.id) ?? [], cost)),
    };
  });
  return {
    bars, groups, current, total: summarize(current, cost),
    previous: summarize(within(dates[0]!.prior, dates.at(-1)!.priorEnd), cost),
    days: dates.reduce((sum, d) => sum + d.days, 0),
  };
}

export function rank(rows: Row[], cost: boolean) {
  return Array.from(Map.groupBy(rows, r => r.discussionId), ([id, items]) => ({
    id, items, total: summarize(items, cost),
  })).sort((a, b) => b.total.value - a.total.value || b.total.known - a.total.known);
}
