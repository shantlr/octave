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
export type Overrides = Partial<Pick<OctieTemplate, "model" | "schedule" | "instructions">> & {
  reflection?: boolean;
  inputLimit?: number;
  outputLimit?: number;
  paused?: boolean;
  cap?: number;
};

export interface GlobalOctie {
  templateId: string;
  projects: string[];
  combined: boolean;
  runner: string;
  overrides: Overrides;
}

export interface OctieBudget {
  tokens: number;
  day: number;
  time: string;
  zone: string;
  concurrency: number;
}

export const defaultBudget: OctieBudget = { tokens: 100000, day: 1, time: "00:00", zone: "local", concurrency: 3 };
export interface OctieRun {
  scope: string;
  templateId: string;
  projects: string[];
  combined: boolean;
  global: boolean;
  started: number;
  due: number;
  catchUp: boolean;
  role: string;
  reflection?: {
    input: number;
    output: number;
    inputLimit: number;
    outputLimit: number;
    baseInput: number;
    baseOutput: number;
  };
  tokens: number;
  cap?: number;
  skipped: number;
  status: "starting" | "running" | "waiting" | "pending" | "paused" | "completed" | "failed" | "ended";
  submission: string;
  read?: boolean;
  continued?: boolean;
  prompt?: string;
  checked?: number;
  remoteRoots?:string[];
  answer?: { request:string; decision:"allow"|"deny" };
}
export interface Library {
  used?: number;
  preparation?: Record<string,string>;
  globals?: GlobalOctie[];
  budget?: OctieBudget;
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

/** Sunday-based calendar arithmetic in the reset zone, independent of the schedule zone. */
export function nextOctieReset(budget: OctieBudget, now: number) {
  if (!Number.isFinite(now) || !Number.isInteger(budget.day) || budget.day < 0 || budget.day > 6 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(budget.time)) throw new Error("Invalid reset");
  const format = new Intl.DateTimeFormat("en-GB", {
    ...(budget.zone !== "local" && { timeZone: budget.zone }),
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23"
  });
  const wallTime = (instant: number) => {
    const parts = Object.fromEntries(format.formatToParts(instant).map(p => [p.type, Number(p.value)]));
    return Date.UTC(parts["year"]!, parts["month"]! - 1, parts["day"]!, parts["hour"]!, parts["minute"]!);
  };
  const local = new Date(wallTime(now));
  const day = (budget.day - local.getUTCDay() + 7) % 7;
  local.setUTCDate(local.getUTCDate() + day);
  local.setUTCHours(0, minutes(budget.time), 0, 0);
  // Locate the first occurrence of a repeated hour. In a spring gap use
  // the first available minute after the missing wall time.
  for (let week = 0; week < 2; week++) {
    const target = local.getTime();
    let time = target - (wallTime(target - 86400000) - (target - 86400000));
    while (wallTime(time) < target) time += 60000;
    while (wallTime(time - 60000) >= target) time -= 60000;
    if (time > now) return time;
    local.setUTCDate(local.getUTCDate() + 7);
  }
  throw new Error("Invalid reset date");
}

/** First local cron occurrence strictly after the cursor, including the end of a repeat window. */
export function nextOctieTime(schedule: Schedule, after: number) {
  if (!validSchedule(schedule) || !Number.isFinite(after)) throw new Error("Invalid schedule cursor");
  const day = new Date(after);
  const start = minutes(schedule.start);
  const last = schedule.interval ? minutes(schedule.end) : start;
  for (let offset = 0; offset <= 14; offset++) {
    if (schedule.days.includes(day.getDay())) {
      for (let at = start; at <= last; at += schedule.interval || 1440) {
        const date = new Date(day);
        date.setHours(0,at,0,0);
        // Do not turn a nonexistent local minute into a different scheduled time.
        if (date.getTime() > after && date.getHours()*60 + date.getMinutes() === at) return date.getTime();
      }
    }
    day.setDate(day.getDate() + 1);
  }
  throw new Error("Unreachable schedule");
}

export function octieScopes(library: Library, discussionRunner: (project: string) => string) {
  const scopes = [];
  for (const assignment of library.assignments) {
    const { projectId, templateId } = assignment;
    const template = runSnapshot(library, projectId, templateId);
    if (!template || template.paused) continue;
    scopes.push({ global:false, combined:false, key: JSON.stringify(["project",templateId,projectId]), template,
      projects:[projectId], prepare:[projectId], runner:discussionRunner(projectId) });
  }
  for (const config of library.globals ?? []) {
    const template = library.templates.find(t => t.id === config.templateId);
    if (!template || config.overrides.paused) continue;
    const groups = config.combined ? [config.projects] : config.projects.map(id => [id]);
    for (const projects of groups) {
      scopes.push({ global:true, combined:config.combined, key: JSON.stringify(["global",template.id,config.combined ? null : projects[0]]),
        template:structuredClone({ ...template, ...config.overrides }), projects:[...projects],
        prepare:[...config.projects], runner:config.runner });
    }
  }
  return scopes;
}
