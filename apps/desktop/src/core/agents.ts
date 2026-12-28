import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { AcpConnector, hasProgram, isInstalled, replayConnector, reachProvider, reachStandIn, RoutedConnector, startAgent, startStandIn, toAgentQuota, toObservation, type AcpConnectorOptions, type Reach } from "@octave/agent-acp";
import type { AgentQuota } from "@octave/contracts";
import type { AgentConnector, ScriptedAgent } from "@octave/core";
import type { Record as RecordDiagnostic } from "@octave/core/diagnostics";
import { prepareAttachments } from "./attachments.ts";
import type { CoreSettings } from "./protocol.ts";

/** How often a lost provider is looked for: soon at first, then less often, and for as long as it takes. */
export function reachOf({ agents }: CoreSettings): { reach: Reach; delays: number[] } {
  if (agents?.mode === "stand-in") return { reach: reachStandIn(agents), delays: [200] };
  return { reach: reachProvider, delays: [2000, 5000, 10_000, 20_000, 30_000] };
}

/** The only place that decides whether this Octave can reach a real agent. */
export function createAgents(sample: ScriptedAgent, settings: CoreSettings, record: RecordDiagnostic, onQuota: (quota: AgentQuota) => void): { acp?: AcpConnector; connector: AgentConnector; stats: () => AcpConnector["stats"]; startQuotas: (quotas: AgentQuota[], signal: AbortSignal) => void } {
  const { agents, agentFolder: folder } = settings;
  if (!agents) return { connector: sample, stats: () => ({ prompts: 0, refreshes: 0 }), startQuotas: () => {} };

  const options: Omit<AcpConnectorOptions, "start" | "source"> = {
    folder,
    prepareAttachments: (cwd, text) => prepareAttachments(dirname(settings.databasePath), cwd, text),
    onQuota: (observation) => onQuota(toAgentQuota(observation)),
    onStats: ({ discussionId, runId, selection }, { startMs, firstTextMs, received, duplicates, blockedPermissions, instructionProfile }) =>
      record("adapter.finished", {
        discussionId,
        agentRunId: runId,
        backendId: selection.backendId,
        eventCount: received,
        duplicateCount: duplicates,
        blockedPermissions,
        ...(instructionProfile && { instructionProfile }),
        ...(startMs !== null && { startMs }),
        ...(firstTextMs !== null && { firstTextMs }),
      }),
    onChecked: (backendId, availability, durationMs) => record("adapter.checked", { backendId, durationMs, reason: "reason" in availability ? availability.reason : availability.status }),
  };
  const from = createRequire(import.meta.url).resolve("@octave/agent-acp/package.json");
  const connect = () => {
    // A recording says nothing about the person's subscription, and its profile can also be used live.
    if (agents.mode === "replay") return replayConnector(agents.recordings, { ...options, onQuota: () => {} });
    if (agents.mode === "stand-in") return new AcpConnector({ ...options, source: "replay", reach: reachOf(settings).reach, isInstalled: (id) => hasProgram(id, [join(agents.home, "bin")]), limits: { quiet: 500, recheck: 200 }, start: (provider, cwd) => startStandIn(provider, from, cwd, agents) });
    return new AcpConnector({ ...options, source: "live", reach: reachOf(settings).reach, isInstalled, start: (provider, cwd) => startAgent(provider, from, cwd) });
  };
  const live = connect();
  const startQuotas = (quotas: AgentQuota[], signal: AbortSignal) => {
    for (const observation of quotas.map(toObservation)) if (observation) live.restoreQuota(observation);
    if (agents.mode !== "replay") live.watchQuotas(signal);
  };
  return { acp: live, connector: new RoutedConnector(sample, live), stats: () => live.stats, startQuotas };
}
