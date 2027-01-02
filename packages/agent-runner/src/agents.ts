import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { AcpConnector, backendIds, hasProgram, isInstalled, replayConnector, reachProvider, reachStandIn, readDenials, RoutedConnector, startAgent, startStandIn, startUnattended, toAgentQuota, toObservation, type AccountReport, type AcpConnectorOptions, type Reach } from "@octave/agent-acp";
import type { AgentQuota } from "@octave/contracts";
import type { AgentConnector, ScriptedAgent } from "@octave/core";
import type { Record as RecordDiagnostic } from "@octave/core/diagnostics";
import { prepareAttachments } from "./attachments.ts";
import type { RunSettings } from "./settings.ts";

/** How often a lost provider is looked for: soon at first, then less often, and for as long as it takes. */
export function reachOf({ agents }: RunSettings): { reach: Reach; delays: number[] } {
  if (agents?.mode === "stand-in") return { reach: reachStandIn(agents), delays: [200] };
  return { reach: reachProvider, delays: [2000, 5000, 10_000, 20_000, 30_000] };
}

/** Looks once whether the provider can be reached, and logs why the account check failed. Returns what the look found. */
export async function recordAccountFailure(record: RecordDiagnostic, reach: Reach, { problem, backendId, during, run, adapterMs, requestMs, statusMs }: AccountReport, attempt?: number) {
  const startedAt = performance.now();
  const isReached = await reach(backendId);
  record("account.check-failed", {
    ...(run && { discussionId: run.discussionId, agentRunId: run.runId }),
    backendId, during, adapterMs, requestMs,
    ...(problem && { reason: problem }),
    ...(attempt !== undefined && { attempt }),
    ...(statusMs !== undefined && { statusMs }),
    durationMs: requestMs + (statusMs ?? 0),
    reach: isReached ? "reached" : "unreachable",
    reachMs: Math.round(performance.now() - startedAt),
  });
  return isReached;
}

interface AgentHooks {
  onQuota: (quota: AgentQuota) => void;
  /** Instead of logging a failed account check. */
  onAccount?: (report: AccountReport) => void;
  /** The message of the run has just left for its agent. */
  onSent?: () => void;
}

/** What the agents of this process have to know about messages that another process sends. */
export interface MessageWatch {
  /** The result has to be called when the message was sent, or when its start failed. Only the first call counts. */
  messageStarts: (backendId: string) => (how: "sent" | "failed") => void;
  observeQuota: (quota: AgentQuota) => void;
}

/** The only place that decides whether this Octave can reach a real agent. */
export function createAgents(sample: ScriptedAgent, settings: RunSettings, record: RecordDiagnostic, { onQuota, onAccount, onSent }: AgentHooks): MessageWatch & { acp?: AcpConnector; connector: AgentConnector; stats: () => AcpConnector["stats"]; startQuotas: (quotas: AgentQuota[], signal: AbortSignal) => void } {
  const { agents, agentFolder: folder } = settings;
  if (!agents) return { connector: sample, stats: () => ({ prompts: 0, refreshes: 0 }), startQuotas: () => {}, messageStarts: () => () => {}, observeQuota: () => {} };

  const { reach } = reachOf(settings);
  const options: Omit<AcpConnectorOptions, "start" | "source"> = {
    folder,
    onAccount: onAccount ?? ((report) => void (report.problem && recordAccountFailure(record, reach, report, report.run && 1))),
    ...(onSent && { onSent }),
    // Octave has put them there already, before it sent the message.
    ...(!settings.runner && { prepareAttachments: (cwd: string, text: string) => prepareAttachments(dirname(settings.databasePath), cwd, text) }),
    ...(settings.runner && { unattended: settings.runner }),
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
  const from = settings.runner ? join(settings.runner.adapters, "package.json") : createRequire(import.meta.url).resolve("@octave/agent-acp/package.json");
  const connect = () => {
    // A recording says nothing about the person's subscription, and its profile can also be used live.
    if (agents.mode === "replay") return replayConnector(agents.recordings, { ...options, onQuota: () => {} });
    if (agents.mode === "stand-in") return new AcpConnector({ ...options, source: "replay", ...(agents.hasRules && { hasRules: true }), reach, isInstalled: (id) => hasProgram(id, [join(agents.home, "bin")]), limits: { quiet: 500, recheck: 200, ...(agents.accountLimit !== undefined && { identity: agents.accountLimit }) }, start: (provider, cwd) => startStandIn(provider, from, cwd, agents, !!settings.runner) });
    // The adapters bring the agents along, and nobody has to install them on a runner.
    if (settings.runner) return new AcpConnector({ ...options, source: "live", reach, start: (provider, cwd) => startUnattended(provider, from, cwd, { folder: dirname(settings.databasePath), relay: [process.execPath, process.argv[1]!, "codex"] }) });
    return new AcpConnector({ ...options, source: "live", reach, isInstalled, ...(process.platform === "darwin" && { findDenials: readDenials }), start: (provider, cwd) => startAgent(provider, from, cwd) });
  };
  const live = connect();
  const startQuotas = (quotas: AgentQuota[], signal: AbortSignal) => {
    for (const observation of quotas.map(toObservation)) if (observation) live.restoreQuota(observation);
    if (agents.mode !== "replay") live.watchQuotas(signal);
  };
  const messageStarts = (backendId: string) => {
    const known = backendIds.find((id) => id === backendId);
    return known ? live.messageStarts(known) : () => {};
  };
  const observeQuota = (quota: AgentQuota) => {
    const observation = toObservation(quota);
    if (observation) live.reportQuota(observation);
  };
  return { acp: live, connector: new RoutedConnector(sample, live), stats: () => live.stats, startQuotas, messageStarts, observeQuota };
}
