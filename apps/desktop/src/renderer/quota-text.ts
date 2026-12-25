import { readObservation, toObservation, type MeterReading, type ObservationReading, type PoolReading } from "@octave/agent-acp/quota";
import type { AgentQuota } from "@octave/contracts";

/** One limit as a person reads it. */
export interface LimitText {
  id: string;
  label: string;
  value: string;
  reset: string;
  /** How much is left, for a bar. `null` when nobody can say. */
  left: number | null;
  /** From an older report, so it can have changed. */
  isOld: boolean;
}

export interface QuotaText {
  /** One or two words about the subscription as a whole. Empty when the limits say it better. */
  state: string;
  limits: LimitText[];
  /** Why something is missing or old. */
  note: string;
}

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function formatAge(from: number, now: number) {
  const age = now - from;
  // The clock was changed, so nobody knows.
  if (age < 0) return "at an unknown time";
  if (age < minute) return "just now";
  if (age < hour) return `${Math.floor(age / minute)} min ago`;
  if (age < 2 * day) return `${Math.floor(age / hour)} h ago`;
  return `${Math.floor(age / day)} days ago`;
}

function formatMoment(at: number, now: number) {
  if (new Date(at).toDateString() === new Date(now).toDateString()) return time.format(at);
  return (Math.abs(at - now) < 6 * day ? weekday : date).format(at);
}

const states: Record<PoolReading["state"], string> = { available: "Available", exhausted: "Used up", unavailable: "Not usable now", unknown: "Unknown" };

/** What the agent last said about its subscription, as of `now`. Unknown is never shown as empty or as full. */
export function describeQuota(quota: AgentQuota | undefined, now: number): QuotaText {
  const observation = quota && toObservation(quota);
  const reading = observation && readObservation(observation, now);
  if (!reading || reading.status === "none") return { state: "Not known yet", limits: [], note: "The agent reports it when it works on a message." };
  if (reading.status === "unavailable") return { state: "Unknown", limits: [], note: `The agent could not say it ${formatAge(reading.failedAt!, now)}.` };
  if (reading.status === "empty") return { state: "Not reported", limits: [], note: "The agent gave no data about its subscription." };

  const { account, models } = reading;
  const limits = [...(account?.meters.map((meter) => describeMeter(meter, now, "")) ?? []), ...models.flatMap((pool) => pool.meters.map((meter) => describeMeter(meter, now, pool.model)))];
  const isOld = reading.status === "stale";
  // An agent can send numbers without a verdict. "Unknown" next to a current number would contradict it.
  const saysEnough = account?.state === "unknown" && limits.some(({ left, isOld }) => left !== null && !isOld);
  return { state: isOld ? "Last known" : saysEnough ? "" : account ? states[account.state] : "Not reported", limits, note: describeNote(reading, limits, now) };
}

function describeNote(reading: ObservationReading, limits: LimitText[], now: number) {
  const { status, account, failedAt } = reading;
  const received = `Reported ${formatAge(reading.receivedAt!, now)}`;
  const notes = [failedAt !== null ? `${received}. The agent could not say it again since then.` : status === "stale" ? `${received}, so it can have changed.` : `${received}.`];
  if (!account) notes.push("Nothing was said about the subscription itself.");
  else if (limits.length === 0) notes.push("The agent does not say how much is left.");
  else if (account.state === "unknown" && status !== "stale" && limits.some(({ isOld }) => isOld)) notes.push("A limit has started again since then.");
  return notes.join(" ");
}

function describeMeter(meter: MeterReading, now: number, model: string): LimitText {
  const { lastUsedPercent, freshness, lastStatus, resetsAt } = meter;
  const isFull = lastStatus === "exceeded" || (lastUsedPercent ?? 0) >= 100;
  const left = isFull ? 0 : lastUsedPercent === null ? null : 100 - lastUsedPercent;
  const amount = left === null ? "Not reported" : left === 0 ? "used up" : left < 1 ? "under 1% left" : `${Math.floor(left)}% left`;
  const isOld = freshness !== "current";
  const label = [model, meter.label ?? describeWindow(meter.window) ?? meter.meterId].filter(Boolean).join(" · ");
  // What was left in a window that is over says nothing about the new one.
  const value = left === null ? amount : isOld ? `Was ${amount}` : amount.charAt(0).toUpperCase() + amount.slice(1);
  const reset = resetsAt === null ? "Reset time not reported" : `${freshness === "reset-passed" ? "Started again" : "Resets"} ${formatMoment(Date.parse(resetsAt), now)}`;
  return { id: `${model}-${meter.meterId}`, label, value, reset, left: freshness === "reset-passed" ? null : left, isOld };
}

/** Codex names its limits only by their length. */
function describeWindow(window: string | null) {
  const [, days, hours] = /^P(?:(\d+)D)?(?:T(\d+)H)?$/.exec(window ?? "") ?? [];
  if (days === "7") return "Weekly limit";
  return days ? `${days}-day limit` : hours ? `${hours}-hour limit` : undefined;
}
