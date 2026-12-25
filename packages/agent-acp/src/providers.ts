import type { QuotaPool } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackendId } from "./events.ts";

/** What differs between the two adapters. Everything else follows the protocol. */
export interface Provider {
  backendId: BackendId;
  packageName: string;
  env: Record<string, string>;
  /** Names of the adapter's own settings. */
  options: { model: string; thinking: string; mode: string };
  /** Always set. Without it, a session starts in the mode of the person's own settings, which may approve everything by itself. */
  mode: string;
  /** The part of the quota that every model uses. Others are for one model, or cost extra. */
  planPool: string;
  sessionMeta?: Record<string, unknown>;
}

const claudeCode: Provider = {
  backendId: "claude-code",
  packageName: "@agentclientprotocol/claude-agent-acp",
  env: {},
  options: { model: "model", thinking: "effort", mode: "mode" },
  mode: "default",
  planPool: "plan",
  sessionMeta: {
    claudeCode: {
      options: {
        // No personal hooks, plugins, memories or approvals. Those can run commands and allow tools without asking.
        settingSources: [],
        strictMcpConfig: true,
        // Enough to think and to look something up. There is no tool that changes a file or runs a command.
        tools: ["Read", "Glob", "Grep", "WebSearch", "WebFetch"],
      },
    },
  },
};

const codex: Provider = {
  backendId: "codex",
  packageName: "@agentclientprotocol/codex-acp",
  env: {
    CODEX_CONFIG: JSON.stringify({ features: { hooks: false, apps: false, plugins: false, memories: false }, project_doc_max_bytes: 0 }),
  },
  options: { model: "model", thinking: "reasoning_effort", mode: "mode" },
  // Commands run in a sandbox that cannot write or reach the network. Everything beyond that asks.
  mode: "read-only",
  planPool: "codex",
};

export const providers: Record<BackendId, Provider> = { "claude-code": claudeCode, codex };

const paidPools = ["extra_usage", "credits"];

/** Paid credits can take over when a plan is used up. Octave has to stop before that. */
export function isPlanUsedUp(provider: Provider, pools: QuotaPool[], modelId: string | null) {
  return pools.some(({ poolId, state }) => {
    if (state !== "exhausted" || paidPools.includes(poolId)) return false;
    // The backend's default can be any model, so then each pool counts.
    if (poolId === provider.planPool || modelId === null || modelId === "default") return true;
    return modelId.includes(poolId.split("_").at(-1)!);
  });
}
