import { experimentOf, type UsagePoint } from "@octave/contracts";
import type { WorkspaceData } from "../workspace-state.ts";

export const periods = ["7 days", "30 days", "12 weeks", "1 year"] as const;
export type Period = typeof periods[number];
export const sessionTypes = ["Brainstorming", "Experiment", "Implementation"] as const;
export type SessionType = typeof sessionTypes[number];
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
  const types = new Map(workspace.implementations.map(i => [i.discussionId, experimentOf(i) ? "Experiment" as const : "Implementation" as const]));
  const names = new Map(workspace.catalog.backends.map(b => [b.id, b.name]));
  return points.flatMap(point => {
    if (point.startedMs === null) return [];
    const session = discussions.get(point.discussionId);
    const projectId = session?.homeProjectId || null;
    const type: SessionType = types.get(point.discussionId) ?? "Brainstorming";
    return [{
      ...point, date: calendarDate(point.startedMs), title: session?.title || "Untitled session",
      agent: point.backendId === "claude-code" ? "Claude" : names.get(point.backendId) ?? point.backendId,
      type, projectId, project: projectId ? projects.get(projectId) ?? "Unavailable project" : "No primary project",
    }];
  });
}

export type Row = ReturnType<typeof identify>[number];

/** Both metrics of the same runs. `tokens` and `cost` are `null` while nobody reported any, which is not the same as zero. */
export function summarize(rows: readonly Row[]) {
  let low = 0, high = 0, tokens = 0, reported = 0, priced = 0;
  let isPartial = false, isCostPartial = false;
  for (const { apiEquivalent, totalTokens, report } of rows) {
    if (apiEquivalent && "price" in apiEquivalent) {
      low += apiEquivalent.price.lowUsd;
      high += apiEquivalent.price.highUsd;
      priced++;
    }
    if (totalTokens !== null) {
      tokens += totalTokens;
      reported++;
    }
    if (report === "partial" || report === "missing") isPartial = true;
    if (apiEquivalent?.status !== "complete") isCostPartial = true;
  }
  return {
    runs: rows.length, tokens: reported ? tokens : null, cost: priced ? (low + high) / 2 : null, low, high,
    isPartial, isCostPartial: isPartial || isCostPartial,
  };
}

export type Total = ReturnType<typeof summarize>;

/** In percent, or why there is no percentage that would not mislead. Undated runs could belong to either period. */
export function compare(metric: "tokens" | "cost", now: Total, before: Total, hasUndated: boolean): number | string {
  const isPartial = (total: Total) => metric === "cost" ? total.isCostPartial : total.isPartial;
  const [value, base] = [now[metric], before[metric]];
  if (!now.runs) return "No history";
  if (hasUndated || isPartial(now) || isPartial(before)) return "Partial data";
  if (!before.runs) return "No history";
  return base && value !== null ? 100 * (value / base - 1) : "No baseline";
}

/** In whole percent. `null` without any tokens to share. */
export function shareOf(part: Total, whole: Total) {
  return whole.tokens ? Math.round(100 * (part.tokens ?? 0) / whole.tokens) : null;
}

const most = (a: { total: Total }, b: { total: Total }) => (b.total.tokens ?? -1) - (a.total.tokens ?? -1) || (b.total.cost ?? -1) - (a.total.cost ?? -1);

const groupBy = (rows: readonly Row[], key: (row: Row) => string, label: (row: Row) => string) =>
  Array.from(Map.groupBy(rows, key), ([id, items]) => ({ id, label: label(items[0]!), items, total: summarize(items) }));
export const projectKey = (row: Row) => row.projectId ?? "";
/** The project with the most tokens first. */
export const byProject = (rows: readonly Row[]) => groupBy(rows, projectKey, row => row.project).sort(most);
const byAgent = (rows: readonly Row[]) => groupBy(rows, row => row.backendId, row => row.agent)
  .sort((a, b) => Number(b.id === "codex") - Number(a.id === "codex") || Number(b.id === "claude-code") - Number(a.id === "claude-code") || a.label.localeCompare(b.label));

export function chart(rows: Row[], dates: ReturnType<typeof intervals>) {
  const within = (start: number, end: number) => rows.filter(r => r.date >= start && r.date < end);
  const items = within(dates[0]!.start, dates.at(-1)!.end);
  const projects = byProject(items);
  const bars = dates.map(date => {
    const own = within(date.start, date.end);
    const stacks = Map.groupBy(own, projectKey);
    return {
      ...date, items: own, total: summarize(own), previous: summarize(within(date.prior, date.priorEnd)),
      segments: projects.map(({ id }) => summarize(stacks.get(id) ?? [])),
    };
  });
  const first = dates[0]!, last = dates.at(-1)!;
  return {
    bars, projects, agents: byAgent(items), items, total: summarize(items), previous: summarize(within(first.prior, last.priorEnd)),
    days: dates.reduce((sum, d) => sum + d.days, 0),
  };
}

export type Chart = ReturnType<typeof chart>;

/** The parts of some of the runs, with every project and agent of the whole period in the same order. */
export function breakdown(items: readonly Row[], { projects, agents }: Pick<Chart, "projects" | "agents">) {
  const typed = (rows: readonly Row[]) => sessionTypes.map(type => summarize(rows.filter(row => row.type === type)));
  return {
    total: summarize(items), types: typed(items),
    projects: projects.map(({ id, label }) => {
      const own = items.filter(row => projectKey(row) === id);
      return { id, label, total: summarize(own), types: typed(own) };
    }),
    agents: agents.map(({ id, label }) => ({ id, label, total: summarize(items.filter(row => row.backendId === id)) })),
  };
}

/** Sessions with the most tokens first. */
export function rank(rows: readonly Row[]) {
  return groupBy(rows, r => r.discussionId, row => row.title).sort(most);
}
