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
  return describeReading(reading, now);
}

function describeReading(reading: ObservationReading | undefined, now: number): QuotaText {
  if (!reading || reading.status === "none") return { state: "Not known yet", limits: [], note: "Octave checks limits automatically when you’re signed in." };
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

function countdown(ms: number) {
  const minutes = Math.ceil(ms / minute);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;
  return `${Math.floor(hours / 24)}d${hours % 24 ? ` ${hours % 24}h` : ""}`;
}

/** From how many points of use beyond the elapsed time each level starts. Points are whole, so both limits of a level are exact. */
const paces = [
  { from: 10, tone: "high", title: "High usage" },
  { from: 5, tone: "over", title: "Over pace" },
  { from: 1, tone: "slightly-over", title: "Slightly over pace" },
  { from: -4, tone: "on-pace", title: "On pace" },
  { from: -Infinity, tone: "under", title: "Under pace" },
];

function paceFor(meter: MeterReading | undefined, left: number | null, now: number) {
  if (left === 0) return { tone: "high", title: "Used up", explanation: "" };
  if (!meter?.resetsAt || left === null) return;
  const duration = meter.window === "PT5H" ? 5 * hour : meter.window === "P7D" ? 7 * day : null;
  if (!duration) return;
  const elapsed = 100 * (1 - (Date.parse(meter.resetsAt) - now) / duration);
  if (elapsed < 0 || elapsed >= 100) return;
  // Compare the numbers that the explanation shows, so that the color never contradicts them.
  const used = Math.round(100 - left);
  const passed = Math.round(elapsed);
  const { tone, title } = paces.find(({ from }) => used - passed >= from)!;
  const weekly = meter.window === "P7D";
  const window = weekly ? "week" : "5-hour window";
  const progress = passed === 50 ? `halfway through the ${window}` : `with ${passed}% of the ${window} elapsed`;
  return { tone, title, explanation: `You’ve used ${used}% ${weekly ? "of the weekly limit " : ""}${progress}.` };
}

/** Model limits belong in the details. Only account windows constrain the entire subscription. */
export function summarizeQuota(quota: AgentQuota | undefined, now: number) {
  const observation = quota && toObservation(quota);
  const reading = observation && readObservation(observation, now);
  const { limits, state, note } = describeReading(reading, now);
  const account = reading?.account;
  const details = limits.map((limit, index) => {
    const meter = account?.meters[index];
    const label = meter?.window === "PT5H" ? "5 hours" : meter?.window === "P7D" ? "Weekly" : limit.label;
    const until = meter?.resetsAt ? Date.parse(meter.resetsAt) - now : 0;
    return { ...limit, label, meter, reset: until > 0 ? `Resets in ${countdown(until)}` : limit.reset };
  });
  const current = reading?.status === "reported" && reading.failedAt === null && account && account.state !== "unavailable";
  const tightest = current ? details.filter((item) => item.meter && !item.isOld && item.left !== null).sort((a, b) => a.left! - b.left!)[0] : undefined;
  const left = current && account.state === "exhausted" ? 0 : tightest?.left ?? null;
  const selected = tightest?.left === left ? tightest : undefined;
  const pace = paceFor(selected?.meter, left, now);
  const percent = left === null ? "—" : left > 0 && left < 1 ? "<1%" : `${Math.floor(left)}%`;
  const updated = reading?.receivedAt != null ? `Updated ${formatAge(reading.receivedAt, now).replace(" min ", "m ")}` : "";
  return { details, selected, left, percent, updated, pace, note: left === null ? [state, note].filter(Boolean).join(". ") : "" };
}
