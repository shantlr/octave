import { existsSync } from "node:fs";
import { join } from "node:path";
import { installedAdapter, startAdapter } from "./adapter.ts";
import type { BackendId } from "./events.ts";
import type { Provider } from "./providers.ts";
import type { Reach } from "./reach.ts";

export interface StandIns {
  /** Takes the place of the agent's own program, and passes every line to the socket. */
  bridge: string;
  /** An empty folder instead of the person's home, so no account or setting is in reach. */
  home: string;
  /** Where the test listens that plays the agent. */
  sockets: Record<BackendId, string>;
  /** Milliseconds for the account status, so a test need not wait as long as a person. */
  accountLimit?: number;
  /** Applies the rules of each kind of session, as for a real agent. Without it, every request of the test reaches the person. */
  hasRules?: true;
}

/** A test takes the provider of one agent away with this file, and gives it back by removing it. */
export const outageFile = (home: string, backendId: BackendId) => join(home, `offline-${backendId}`);

export const reachStandIn = ({ home }: StandIns): Reach => (backendId) => Promise.resolve(!existsSync(outageFile(home, backendId)));

/** Starts the real, pinned adapter with the settings of Octave, above an agent that a test plays. There is no model, network or credential. */
export function startStandIn({ backendId, packageName, env }: Provider, from: string, cwd: string, { bridge, home, sockets }: StandIns, keepsErrors = false) {
  const command = installedAdapter(packageName, from);
  const program = backendId === "codex" ? "CODEX_PATH" : "CLAUDE_CODE_EXECUTABLE";
  return startAdapter({ ...command, env: { ...command.env, ...env, HOME: home, OCTAVE_STEERING_SOCKET: sockets[backendId], [program]: bridge } }, cwd, { keepsErrors });
}
