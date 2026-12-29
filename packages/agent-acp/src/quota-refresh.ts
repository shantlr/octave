import { methods } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { connectClient, type AccountCheck } from "./account.ts";
import type { Adapter } from "./adapter.ts";
import { SessionError } from "./events.ts";
import { refreshInterval, type QuotaObservation } from "./quota-meters.ts";
import type { Provider } from "./providers.ts";
import type { QuotaReport } from "./session.ts";

/** Recheck the stored timestamps on wake-up. A discussion may have refreshed them since the timer was set. */
export function remainingCooldown({ backendId, snapshot, failedAt }: QuotaObservation, now: number) {
  // Codex may be asked again soon after it could not say. Only numbers make another look unnecessary.
  const last = backendId === "codex" ? snapshot?.receivedAt : failedAt ?? snapshot?.receivedAt;
  if (last === undefined || last > now) return 0;
  // Claude's adapter can return no pools on a throttled read, even on the first attempt.
  const interval = backendId === "claude-code" && (failedAt !== null || !snapshot?.pools.length) ? 60 * 60_000 : refreshInterval[backendId];
  return Math.max(0, interval - (now - last));
}

/**
 * What is known after another word about the same account. `next` can come from another process of Octave, so it can be older
 * than what is known, and it knows nothing about earlier words. `isUpdate` when the agent said it by itself.
 */
export function mergeQuota(known: QuotaObservation, next: QuotaObservation, now: number, { hidesFailedQuota, isUpdate = false }: Pick<Provider, "hidesFailedQuota"> & { isUpdate?: boolean }): QuotaObservation {
  const latest = ({ snapshot, failedAt }: QuotaObservation) => Math.max(snapshot?.receivedAt ?? 0, failedAt ?? 0);
  // Nobody is signed in any more. A time in the future comes from a wrong clock, and would keep everything else out.
  if (!next.snapshot && next.failedAt === null) return next;
  if (latest(next) < latest(known) && latest(known) <= now) return known;
  const { snapshot, failedAt } = next;
  // An empty answer can hide a failed read. It may not erase values, which get old by themselves. An update is only empty when they are gone.
  if (!isUpdate && snapshot?.pools.length === 0 && hidesFailedQuota && known.snapshot?.pools.length) return { ...known, failedAt: failedAt ?? snapshot.receivedAt };
  const isKnownNewer = known.snapshot && (!snapshot || (known.snapshot.receivedAt > snapshot.receivedAt && known.snapshot.receivedAt <= now));
  return { ...next, snapshot: isKnownNewer ? known.snapshot : snapshot };
}

/** One status request, without a discussion, prompt, or any of the person's project settings. */
export async function fetchQuota(provider: Provider, adapter: Adapter, cwd: string, signal: AbortSignal, { startedAt, onAccount }: { startedAt?: number; onAccount?: (check: AccountCheck) => void } = {}): Promise<QuotaReport | "signed-out"> {
  let isOver = false;
  const { app, initialize, requireSubscription } = connectClient({}, { ...(startedAt !== undefined && { startedAt }), onAccount: (check) => isOver || onAccount?.(check) });
  const connection = app.connect(adapter.stream);
  const { agent } = connection;
  async function ask(): Promise<QuotaReport> {
    await initialize(agent);
    await requireSubscription(agent);
    // Claude reads usage through an open SDK session. Codex reads the account directly.
    if (provider.backendId === "claude-code") {
      if (!provider.isolatedMeta) throw new Error("No temporary session available");
      await agent.request(methods.agent.session.new, { cwd, _meta: provider.isolatedMeta });
    }
    const { pools } = await agent.request(methods.agent.quota.status, {});
    return { type: "answer", pools };
  }

  const cancelled = Promise.withResolvers<never>();
  const cancel = () => cancelled.reject(new Error("Quota check stopped"));
  const timeout = setTimeout(cancel, 40_000);
  signal.addEventListener("abort", cancel);
  try {
    return await Promise.race([ask(), cancelled.promise, adapter.exited.then(() => ({ type: "failed" } as const))]);
  } catch (error) {
    if ((error instanceof SessionError && error.reason === "signed-out") || (error as { code?: unknown })?.code === -32000) return "signed-out";
    return { type: "failed" };
  } finally {
    isOver = true;
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    connection.close();
    await adapter.stop();
  }
}
