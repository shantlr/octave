/** One limit as the agent reported it. Everything can be missing, and missing is never zero. */
export interface QuotaMeterReport {
  meterId: string;
  label: string | null;
  usedPercent: number | null;
  used: number | null;
  limit: number | null;
  remaining: number | null;
  unit: string | null;
  /** The agent's own word, such as `ok`, `warning` or `exceeded`. */
  status: string | null;
  /** As sent, which need not be a date. */
  resetsAt: string | null;
  /** ISO 8601 duration, such as `PT5H`. */
  window: string | null;
}

export interface QuotaPoolReport {
  poolId: string;
  label: string | null;
  state: string | null;
  meters: QuotaMeterReport[];
}

/**
 * The last word of one agent about its subscription, for display only. It is kept across restarts and never asked for,
 * so it can be old. What it means depends on the time at which it is read.
 */
export interface AgentQuota {
  backendId: string;
  /** `null` when nothing was reported, or nobody is signed in any more. */
  snapshot: { pools: QuotaPoolReport[]; /** Unix milliseconds. */ receivedAt: number } | null;
  /** When the agent last could not say it, if it did not since. */
  failedAt: number | null;
}
