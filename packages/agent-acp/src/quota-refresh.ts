import { methods } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { connectClient, type AccountCheck } from "./account.ts";
import type { Adapter } from "./adapter.ts";
import { SessionError } from "./events.ts";
import { refreshInterval, type QuotaObservation } from "./quota-meters.ts";
import type { Provider } from "./providers.ts";
import type { QuotaReport } from "./session.ts";

/** Recheck the stored timestamps on wake-up. A discussion may have refreshed them since the timer was set. */
export function remainingCooldown({ backendId, snapshot, failedAt }: QuotaObservation, now: number) {
  if (backendId !== "claude-code") return 0;
  const last = failedAt ?? snapshot?.receivedAt;
  if (last === undefined || last > now) return 0;
  // Claude's adapter can return no pools on a throttled read, even on the first attempt.
  const interval = failedAt !== null || !snapshot?.pools.length ? 60 * 60_000 : refreshInterval[backendId];
  return Math.max(0, interval - (now - last));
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
