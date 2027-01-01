import type { AgentSelection } from "./agents.ts";

export interface Schedule {
  days: number[];
  start: string;
  interval: 0 | 30 | 60 | 120 | 240 | 360;
  end: string;
}

export interface OctieText {
  name: string;
  role: string;
  read: string;
  instructions: string;
  result: string;
}
export interface OctieTemplate extends OctieText {
  id: string;
  model: AgentSelection;
  schedule: Schedule;
}
export type Overrides = Partial<Pick<OctieTemplate, "model" | "schedule" | "instructions">>;
export interface Library {
  templates: OctieTemplate[];
  assignments: { projectId: string; templateId: string; overrides: Overrides }[];
}

function minutes(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export function validSchedule(s: Schedule) {
  const valid = (time: string) => typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  return !!s && Array.isArray(s.days) && s.days.length > 0 && s.days.length <= 7 &&
    s.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6) &&
    new Set(s.days).size === s.days.length && valid(s.start) && valid(s.end) &&
    [0,30,60,120,240,360].includes(s.interval) && (!s.interval || s.end > s.start);
}

/** Inclusive local window. Group hours by minute to avoid extra runs at the edges. */
export function cronExpressions(s: Schedule) {
  if (!validSchedule(s)) throw new Error("Invalid schedule");
  const groups = new Map<number, number[]>();
  for (let time = minutes(s.start); time <= (s.interval ? minutes(s.end) : minutes(s.start)); time += s.interval || 1440) {
    const minute = time % 60;
    const hours = groups.get(minute) ?? [];
    hours.push(Math.floor(time / 60));
    groups.set(minute, hours);
  }
  return Array.from(groups, ([minute, hours]) => [minute, hours.join(","), "*", "*", s.days.join(",")].join(" "));
}

/** Resolve only at launch. Never write inherited fields into an assignment. */
export function runSnapshot(library: Library, projectId: string, templateId: string) {
  const assignment = library.assignments.find(a => a.projectId === projectId && a.templateId === templateId);
  const template = library.templates.find(t => t.id === templateId);
  if (!assignment || !template) return undefined;
  const settings = { ...template, ...assignment.overrides };
  return structuredClone({ ...settings, projectId, cron: cronExpressions(settings.schedule) });
}
