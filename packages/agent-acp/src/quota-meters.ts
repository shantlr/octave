import type { QuotaMeter, QuotaPool } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackendId } from "./backends.ts";
import { providers } from "./providers.ts";

/** One answer to `quota/status`, or one `quota/status_update`. Each replaces the one before it, also when it has no pools. */
export interface QuotaSnapshot {
  backendId: BackendId;
  pools: QuotaPool[];
  /** When Octave got it, in Unix milliseconds. */
  receivedAt: number;
}

/** The last word of one agent about its quota. Keep it as it is, and read it with `readObservation` when it is needed. */
export interface QuotaObservation {
  backendId: BackendId;
  /** The latest answer or update of any session. Null when there was none since Octave started. */
  snapshot: QuotaSnapshot | null;
  /** When the agent last could not say it, in Unix milliseconds. Null when it did since then. Never removes the snapshot. */
  failedAt: number | null;
}

/**
 * - `none`: nobody asked yet, or nobody is signed in any more.
 * - `unavailable`: the agent was asked and could not say, and nothing is left from before.
 * - `empty`: the agent answered recently that it has no quota data. That is neither room nor a used up plan. From Claude Code it can
 *   also be a failed read, which its adapter does not tell.
 * - `stale`: the last answer is too old to rely on.
 * - `reported`: recent values. A window can still have started again since then, see `freshness` of each meter.
 */
export type ObservationStatus = "none" | "unavailable" | "empty" | "stale" | "reported";

/**
 * - `current`: recent enough to rely on.
 * - `stale`: too old.
 * - `reset-passed`: about a window that is over. Only a refresh can tell how full the new one is.
 */
export type Freshness = "current" | "stale" | "reset-passed";

export interface MeterReading {
  meterId: string;
  label: string | null;
  /** How full the window is now. Null when unknown, which is not the same as 0. Can be above 100. */
  usedPercent: number | null;
  /** What the agent last reported, even when it no longer holds. */
  lastUsedPercent: number | null;
  /** As the agent sent it. Kept after the time has passed. */
  resetsAt: string | null;
  /** Length of the window as an ISO 8601 duration, such as `PT5H`. */
  window: string | null;
  freshness: Freshness;
  /** The agent's own judgement, as last reported. */
  lastStatus: "ok" | "warning" | "exceeded" | null;
  /** Amounts as last reported, such as a credit balance. A currency is in its main unit. */
  lastAmounts: { used: number | null; limit: number | null; remaining: number | null; unit: string | null };
  /** Values that were sent but make no sense. They read as unknown. */
  invalid: ("usedPercent" | "resetsAt")[];
}

export interface PoolReading {
  poolId: string;
  label: string | null;
  /** Whether the pool can be used now. `unknown` is neither a yes nor a no. */
  state: "available" | "exhausted" | "unavailable" | "unknown";
  meters: MeterReading[];
}

export interface QuotaReading {
  /** `none`: nothing received yet. `empty`: the agent answered without data, as Claude Code does before its first session. */
  source: "none" | "empty" | "reported";
  /** The part of the subscription that every model uses. Null when not reported. */
  account: PoolReading | null;
  /** Limits of the subscription for one model each, on top of the account's. */
  models: (PoolReading & { model: string })[];
  /** Paid usage beyond the subscription. Says nothing about the subscription itself. */
  credits: PoolReading | null;
  /** Pools that this version does not know. They may limit the subscription, or cost money. */
  unrecognized: PoolReading[];
}

export interface ObservationReading extends QuotaReading {
  backendId: BackendId;
  status: ObservationStatus;
  /** When Octave got the values, in Unix milliseconds. */
  receivedAt: number | null;
  /** Set when a later question failed, so the values are the last known ones. */
  failedAt: number | null;
}

const creditPools: Record<BackendId, string> = { "claude-code": "extra_usage", codex: "credits" };

const minute = 60_000;
export const refreshInterval: Record<BackendId, number> = { "claude-code": 15 * minute, codex: 3 * minute };

// Allow a background check to finish before the displayed number goes stale.
function defaultMaxAgeMs(id: BackendId) {
  return refreshInterval[id] + 2 * minute;
}

/** Reads an observation as of `now`. The result has to be read again later, because time alone changes it. */
export function readObservation({ backendId, snapshot, failedAt }: QuotaObservation, now: number, maxAgeMs = defaultMaxAgeMs(backendId)): ObservationReading {
  return { ...readQuota(snapshot ?? undefined, now, maxAgeMs), backendId, status: statusOf(snapshot, failedAt, now, maxAgeMs), receivedAt: snapshot?.receivedAt ?? null, failedAt };
}

function statusOf(snapshot: QuotaSnapshot | null, failedAt: number | null, now: number, maxAgeMs: number): ObservationStatus {
  // An empty answer leaves nothing to fall back on when a later question fails.
  if (failedAt !== null && !snapshot?.pools.length) return "unavailable";
  if (!snapshot) return "none";
  if (isTooOld(snapshot, now, maxAgeMs)) return "stale";
  return snapshot.pools.length === 0 ? "empty" : "reported";
}

/** A negative age means that the clock was changed, so the real age is unknown. */
function isTooOld({ receivedAt }: QuotaSnapshot, now: number, maxAgeMs: number) {
  const age = now - receivedAt;
  return !(age >= 0 && age <= maxAgeMs);
}

/** Reads a snapshot as of `now`. Keep the snapshot rather than the result, because time alone changes the result. */
export function readQuota(snapshot: QuotaSnapshot | undefined, now: number, maxAgeMs?: number): QuotaReading {
  const reading: QuotaReading = { source: "none", account: null, models: [], credits: null, unrecognized: [] };
  if (!snapshot) return reading;
  const { backendId, pools } = snapshot;
  reading.source = pools.length === 0 ? "empty" : "reported";
  const isStale = isTooOld(snapshot, now, maxAgeMs ?? defaultMaxAgeMs(backendId));

  for (const pool of pools) {
    const read = readPool(pool, now, isStale);
    const model = modelOf(backendId, pool);
    if (pool.poolId === providers[backendId].planPool) reading.account = read;
    else if (pool.poolId === creditPools[backendId]) reading.credits = read;
    else if (model !== null) reading.models.push({ ...read, model });
    else reading.unrecognized.push(read);
  }
  return reading;
}

/** The model's name for display. It is not always the ID that a session uses. */
function modelOf(backendId: BackendId, { poolId, label }: QuotaPool) {
  if (backendId === "claude-code") {
    const slug = /^seven_day_(.+)$/.exec(poolId)?.[1];
    return slug === undefined ? null : label?.replace(/ weekly$/, "") || slug;
  }
  // The adapter uses this prefix for a limit whose own name would clash with the credits.
  return poolId.startsWith("limit:") ? null : label || poolId;
}

function readPool(pool: QuotaPool, now: number, isStale: boolean): PoolReading {
  const meters = pool.meters.map((meter) => readMeter(meter, now, isStale));
  return { poolId: pool.poolId, label: pool.label ?? null, state: isStale ? "unknown" : stateOf(pool, meters), meters };
}

function stateOf({ state }: QuotaPool, meters: MeterReading[]): PoolReading["state"] {
  const full = meters.filter((meter) => meter.lastStatus === "exceeded" || (meter.lastUsedPercent ?? 0) >= 100);
  const isStillFull = full.some((meter) => meter.freshness === "current");
  // Codex leaves the state out when it does not know it.
  if (state === undefined || state === null) return isStillFull ? "exhausted" : "unknown";
  if (state === "available") return "available";
  // The window that was full is over. That does not prove that there is room again.
  if (state === "exhausted") return full.length > 0 && !isStillFull ? "unknown" : "exhausted";
  // The protocol asks to read any other value like this.
  return "unavailable";
}

function readMeter(meter: QuotaMeter, now: number, isStale: boolean): MeterReading {
  const invalid: MeterReading["invalid"] = [];
  let lastUsedPercent = meter.usedPercent ?? null;
  if (lastUsedPercent !== null && !(Number.isFinite(lastUsedPercent) && lastUsedPercent >= 0)) {
    lastUsedPercent = null;
    invalid.push("usedPercent");
  }
  let resetsAt = meter.resetsAt ?? null;
  if (resetsAt !== null && Number.isNaN(Date.parse(resetsAt))) {
    resetsAt = null;
    invalid.push("resetsAt");
  }
  const freshness: Freshness = resetsAt !== null && Date.parse(resetsAt) <= now ? "reset-passed" : isStale ? "stale" : "current";
  const { status } = meter;
  return {
    meterId: meter.meterId,
    label: meter.label ?? null,
    usedPercent: freshness === "current" ? lastUsedPercent : null,
    lastUsedPercent,
    resetsAt,
    window: meter.window ?? null,
    freshness,
    lastStatus: status === "ok" || status === "warning" || status === "exceeded" ? status : null,
    lastAmounts: { used: meter.used ?? null, limit: meter.limit ?? null, remaining: meter.remaining ?? null, unit: meter.unit ?? null },
    invalid,
  };
}
