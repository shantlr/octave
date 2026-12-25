import type { AgentQuota } from "@octave/contracts";
import type { QuotaObservation } from "./quota-meters.ts";

/** What a window may see of an observation. Fields are picked one by one, because adapters add their own data and account links. */
export function toAgentQuota({ backendId, snapshot, failedAt }: QuotaObservation): AgentQuota {
  const pools = snapshot?.pools.map(({ poolId, label, state, meters }) => ({
    poolId,
    label: label ?? null,
    state: state ?? null,
    meters: meters.map((meter) => ({
      meterId: meter.meterId,
      label: meter.label ?? null,
      usedPercent: meter.usedPercent ?? null,
      used: meter.used ?? null,
      limit: meter.limit ?? null,
      remaining: meter.remaining ?? null,
      unit: meter.unit ?? null,
      status: meter.status ?? null,
      resetsAt: meter.resetsAt ?? null,
      window: meter.window ?? null,
    })),
  }));
  return { backendId, snapshot: snapshot && pools ? { pools, receivedAt: snapshot.receivedAt } : null, failedAt };
}

/** The way back, so the same rules read it after a restart and in a window. */
export function toObservation({ backendId, snapshot, failedAt }: AgentQuota): QuotaObservation | undefined {
  if (backendId !== "claude-code" && backendId !== "codex") return undefined;
  return { backendId, snapshot: snapshot && { ...snapshot, backendId }, failedAt };
}
