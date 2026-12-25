import { createRequire } from "node:module";
import { AcpConnector, installedAdapter, replayConnector, RoutedConnector, startAdapter, type AcpConnectorOptions } from "@octave/agent-acp";
import type { AgentConnector, ScriptedAgent } from "@octave/core";
import type { Record as RecordDiagnostic } from "@octave/core/diagnostics";
import type { CoreSettings } from "./protocol.ts";

/** The only place that decides whether this Octave can reach a real agent. */
export function createAgents(sample: ScriptedAgent, settings: CoreSettings, record: RecordDiagnostic): { connector: AgentConnector; stats: () => AcpConnector["stats"] } {
  const { agents, agentFolder: folder } = settings;
  if (!agents) return { connector: sample, stats: () => ({ prompts: 0, refreshes: 0 }) };

  const options: Omit<AcpConnectorOptions, "start" | "source"> = {
    folder,
    onStats: ({ discussionId, runId, selection }, { startMs, firstTextMs, received, duplicates }) =>
      record("adapter.finished", {
        discussionId,
        agentRunId: runId,
        backendId: selection.backendId,
        eventCount: received,
        duplicateCount: duplicates,
        ...(startMs !== null && { startMs }),
        ...(firstTextMs !== null && { firstTextMs }),
      }),
    onChecked: (backendId, availability, durationMs) => record("adapter.checked", { backendId, durationMs, reason: "reason" in availability ? availability.reason : availability.status }),
  };
  const live =
    agents.mode === "replay"
      ? replayConnector(agents.recordings, options)
      : new AcpConnector({
          ...options,
          source: "live",
          start: ({ packageName, env }, cwd) => {
            const command = installedAdapter(packageName, createRequire(import.meta.url).resolve("@octave/agent-acp/package.json"));
            return startAdapter({ ...command, env: { ...command.env, ...env } }, cwd);
          },
        });
  return { connector: new RoutedConnector(sample, live), stats: () => live.stats };
}
