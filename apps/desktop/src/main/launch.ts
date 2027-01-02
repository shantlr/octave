import { isScenarioName, profileKinds, type MemorySettings, type ProfileKind, type ScenarioName } from "@octave/contracts";
import type { AgentAccess } from "@octave/agent-runner/settings";

export type { AgentAccess };

/** What a launcher hands to one Octave process, as JSON in OCTAVE_LAUNCH. */
export interface Launch {
  profile: { root: string; id: string; kind: ProfileKind };
  launchId: string;
  branch: string;
  scenario: ScenarioName;
  /** Hidden windows never appear, take focus or show in the Dock. */
  hidden: boolean;
  /** Hidden instances have nobody to answer, so they quit without the question unless a test asks for it. */
  askBeforeQuit?: boolean;
  /** Shows the first window without taking the keyboard, for a restart nobody asked for. */
  keepFocus?: boolean;
  /** Milliseconds between scripted agent steps. Tests leave it out and deliver each step themselves. */
  stepDelay?: number;
  /** Address of the Vite server. Only for development profiles. */
  rendererUrl?: string;
  /** Without it, there are only sample agents. */
  agents?: AgentAccess;
  /** What a profile starts with where nobody has changed the settings of the memory. The installed app names nothing, and so has the defaults. */
  memory?: Partial<MemorySettings>;
  /** Only for tests: stands in for the checkout and commit that an installed app was built from. */
  updates?: UpdateSource;
  /** Only for tests: milliseconds without progress after which a launch counts as stuck. */
  startupPatience?: number;
  /** Only for tests: a shell without the settings of whoever runs them. */
  terminalShell?: { file: string; args: string[] };
  /** Only for tests: where editors are looked for, and what starts them instead of the system. Without it, a test has no editor. */
  editors?: { folders: string[]; opener: string };
  /** Only for tests: SSH settings that lead to their own runner. Without it, a test has no runner. */
  sshConfig?: string;
}

/** Where the installed app came from, and so where its next build comes from. */
export interface UpdateSource {
  checkout: string;
  revision: string;
}

export const launchVariable = "OCTAVE_LAUNCH";

export class LaunchError extends Error {
  override name = "LaunchError";
}

const idPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** Refuses to guess. Without a complete launch there is no profile, and no other profile to fall back to. */
export function parseLaunch(json: string | undefined): Launch {
  if (json === undefined) throw new LaunchError("No profile was given. Start Octave with pnpm dev or pnpm start.");
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new LaunchError("The launch settings are not valid JSON");
  }
  const input = object(value);
  const profile = object(input["profile"]);
  const { id, root, kind } = profile;
  const { launchId, branch, scenario, hidden, askBeforeQuit, keepFocus, stepDelay, rendererUrl, agents, memory, updates, terminalShell, editors, startupPatience, sshConfig } = input;

  if (typeof id !== "string" || !idPattern.test(id)) throw new LaunchError("The profile ID is not valid");
  if (typeof root !== "string") throw new LaunchError("The profile folder is missing");
  if (kind === "personal" || !profileKinds.includes(kind as ProfileKind)) throw new LaunchError("The profile kind is not valid");
  if (typeof launchId !== "string" || !idPattern.test(launchId)) throw new LaunchError("The launch ID is not valid");
  if (typeof branch !== "string" || branch.length > 200) throw new LaunchError("The branch is not valid");
  if (!isScenarioName(scenario)) throw new LaunchError("The scenario does not exist");
  if (typeof hidden !== "boolean") throw new LaunchError("The window setting is missing");
  if (askBeforeQuit !== undefined && typeof askBeforeQuit !== "boolean") throw new LaunchError("The quit setting is not valid");
  if (keepFocus !== undefined && typeof keepFocus !== "boolean") throw new LaunchError("The focus setting is not valid");
  if (stepDelay !== undefined && (typeof stepDelay !== "number" || !(stepDelay > 0))) throw new LaunchError("The step delay is not valid");
  if (startupPatience !== undefined && (kind !== "test" || typeof startupPatience !== "number" || !(startupPatience > 0))) throw new LaunchError("The startup setting is not valid");
  if (sshConfig !== undefined && (kind !== "test" || typeof sshConfig !== "string")) throw new LaunchError("The SSH setting is not valid");
  if (rendererUrl !== undefined && (kind !== "development" || typeof rendererUrl !== "string" || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(rendererUrl))) {
    throw new LaunchError("The renderer address is not valid");
  }

  return {
    ...(agents !== undefined && { agents: parseAgents(agents, kind as ProfileKind) }),
    ...(memory !== undefined && { memory: parseMemory(memory) }),
    ...(updates !== undefined && { updates: parseUpdates(updates, kind as ProfileKind) }),
    ...(terminalShell !== undefined && { terminalShell: parseShell(terminalShell, kind as ProfileKind) }),
    ...(editors !== undefined && { editors: parseEditors(editors, kind as ProfileKind) }),
    profile: { id, root, kind: kind as ProfileKind },
    launchId,
    branch,
    scenario,
    hidden,
    ...(askBeforeQuit !== undefined && { askBeforeQuit }),
    ...(keepFocus !== undefined && { keepFocus }),
    ...(stepDelay !== undefined && { stepDelay }),
    ...(rendererUrl !== undefined && { rendererUrl }),
    ...(startupPatience !== undefined && { startupPatience }),
    ...(sshConfig !== undefined && { sshConfig }),
  };
}

function parseAgents(value: unknown, kind: ProfileKind): AgentAccess {
  const { mode, recordings, bridge, home, sockets, accountLimit, hasRules } = object(value);
  if (mode === "replay" && typeof recordings === "string") return { mode, recordings };
  if (mode === "stand-in" && kind === "test" && typeof bridge === "string" && typeof home === "string") {
    const { "claude-code": claude, codex } = object(sockets);
    if (typeof claude === "string" && typeof codex === "string") return { mode, bridge, home, sockets: { "claude-code": claude, codex }, ...(typeof accountLimit === "number" && { accountLimit }), ...(hasRules === true && { hasRules }) };
  }
  // Tests run often and without anyone watching.
  if (mode === "live" && kind === "development") return { mode };
  throw new LaunchError("The agent setting is not valid");
}

function parseUpdates(value: unknown, kind: ProfileKind): UpdateSource {
  const { checkout, revision } = object(value);
  if (kind !== "test" || typeof checkout !== "string" || typeof revision !== "string") throw new LaunchError("The update setting is not valid");
  return { checkout, revision };
}

function parseShell(value: unknown, kind: ProfileKind) {
  const { file, args } = object(value);
  if (kind !== "test" || typeof file !== "string" || !Array.isArray(args) || !args.every((arg) => typeof arg === "string")) throw new LaunchError("The shell setting is not valid");
  return { file, args };
}

function parseEditors(value: unknown, kind: ProfileKind) {
  const { folders, opener } = object(value);
  if (kind !== "test" || typeof opener !== "string" || !Array.isArray(folders) || !folders.every((folder) => typeof folder === "string")) throw new LaunchError("The editor setting is not valid");
  return { folders, opener };
}

function parseMemory(value: unknown): Partial<MemorySettings> {
  const { isCapturing, backgroundTokens } = object(value);
  if (isCapturing !== undefined && typeof isCapturing !== "boolean") throw new LaunchError("The memory setting is not valid");
  if (backgroundTokens !== undefined && (typeof backgroundTokens !== "number" || !Number.isSafeInteger(backgroundTokens) || backgroundTokens < 0)) throw new LaunchError("The allowance for the memory is not valid");
  return { ...(isCapturing !== undefined && { isCapturing }), ...(backgroundTokens !== undefined && { backgroundTokens }) };
}

function object(value: unknown) {
  if (typeof value !== "object" || value === null) throw new LaunchError("The launch settings are incomplete");
  return value as Record<string, unknown>;
}
