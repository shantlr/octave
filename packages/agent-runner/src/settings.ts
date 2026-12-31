import type { UnattendedPlace } from "@octave/agent-acp";
import type { ScenarioName } from "@octave/contracts";

/** `replay` plays recordings of real agents. `stand-in` runs the real adapters above agents that a test plays. Only `live` can use a subscription. */
export type AgentAccess = { mode: "live" } | { mode: "replay"; recordings: string } | { mode: "stand-in"; bridge: string; home: string; sockets: Record<"claude-code" | "codex", string>; accountLimit?: number; hasRules?: true };

/** Everything that running an agent needs to know. Nothing in here may depend on the desktop app. */
export interface RunSettings {
  profileId: string;
  launchId: string;
  scenario: ScenarioName;
  /** Its folder holds the journals and the attachments. */
  databasePath: string;
  logPath: string;
  testOwner?: number;
  /** Holds the working folder of each discussion with a real agent. */
  agentFolder: string;
  agents?: AgentAccess;
  /** Only on a runner. Octave can be away there for any time, so nothing that waits for it or for the agent has a limit. */
  runner?: RunnerSettings;
}

export interface RunnerSettings extends UnattendedPlace {
  /** The folder in which the adapters are installed. */
  adapters: string;
  /** Changes when the machine or its container starts again. Nothing of a run from before is left then. */
  boot: string;
}
