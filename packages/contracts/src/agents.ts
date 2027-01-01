/** One agent choice. `null` leaves the decision to the backend, which is also right for a backend without that control. */
export interface AgentSelection {
  backendId: string;
  modelId: string | null;
  thinkingId: string | null;
}

/** One model of a backend, without a thinking level. */
export interface ModelRef {
  backendId: string;
  modelId: string;
}

export interface AgentOption {
  id: string;
  name: string;
  description?: string;
}

export interface AgentModel extends AgentOption {
  /** Empty when this model has no thinking control. */
  thinkingLevels: AgentOption[];
}

export type UnavailableReason = "not-installed" | "signed-out" | "billing-unclear" | "start-failed" | "start-timeout";

export type BackendAvailability =
  | { status: "available" }
  /** Nobody has asked this backend yet. Opening an agent choice does. */
  | { status: "unchecked" }
  | { status: "checking" }
  | { status: "unavailable"; reason: UnavailableReason };

export interface AgentBackend extends AgentOption {
  /** Sample backends replay scripts. Windows label them, so a sample is never mistaken for a real agent. */
  kind: "live" | "sample";
  availability: BackendAvailability;
  /** The person turned it off. Only Settings still offers it, and only its earlier discussions name it. */
  isOff?: true;
  /** Empty when the backend offers no choice of model. */
  models: AgentModel[];
  /** Levels that apply while no model is chosen. */
  thinkingLevels: AgentOption[];
  /** What the backend uses while nothing is chosen, for display only. `null` when it does not say. */
  defaults: { modelId: string | null; thinkingId: string | null };
}

/** What the adapters report. Never contains credentials, paths or adapter objects, because windows receive it. */
export interface AgentCatalog {
  backends: AgentBackend[];
}

/** Every agent that a person can turn on or off. Samples count only where there is no real agent. */
export function configurableAgents({ backends }: AgentCatalog): AgentBackend[] {
  const live = backends.filter(({ kind }) => kind === "live");
  return live.length > 0 ? live : backends;
}

/** What a choice of agents may offer. Everything that lists agents goes through this. */
export function offeredAgents(catalog: AgentCatalog): AgentBackend[] {
  return configurableAgents(catalog).filter(({ availability, isOff }) => availability.status === "available" && !isOff);
}

/** An agent that is off takes no new work, whatever was chosen before. */
export function unlessOff({ backends }: AgentCatalog, selection: AgentDefault): AgentDefault {
  return selection && backends.find(({ id }) => id === selection.backendId)?.isOff ? null : selection;
}

export type SelectionProblem = "agent-off" | "unknown-backend" | "backend-unavailable" | "unsupported-model" | "unsupported-thinking";

export function thinkingLevelsFor(backend: AgentBackend, modelId: string | null): AgentOption[] {
  return modelId === null ? backend.thinkingLevels : (backend.models.find(({ id }) => id === modelId)?.thinkingLevels ?? []);
}

/** Never repairs a choice. A choice that no longer works is reported, and the user picks another one. */
export function findSelectionProblem(catalog: AgentCatalog, { backendId, modelId, thinkingId }: AgentSelection): SelectionProblem | undefined {
  const backend = catalog.backends.find(({ id }) => id === backendId);
  if (!backend) return "unknown-backend";
  if (backend.isOff) return "agent-off";
  if (backend.availability.status !== "available") return "backend-unavailable";
  if (modelId !== null && !backend.models.some(({ id }) => id === modelId)) return "unsupported-model";
  if (thinkingId !== null && !thinkingLevelsFor(backend, modelId).some(({ id }) => id === thinkingId)) return "unsupported-thinking";
  return undefined;
}

/** `null` means "Ask each time": a new discussion needs an explicit choice before its first message. */
export type AgentDefault = AgentSelection | null;

/** `null` inherits the global default. An override replaces the whole selection, never single fields. */
export type ProjectAgentOverride = { selection: AgentDefault } | null;

/** A discussion keeps the agent that was chosen for it. A default that is turned off counts as "Ask each time". */
export function resolveAgent({ catalog, defaultAgent }: { catalog: AgentCatalog; defaultAgent: AgentDefault }, project: { agentOverride: ProjectAgentOverride }, discussion: { agent: AgentSelection | null }): AgentDefault {
  return discussion.agent ?? unlessOff(catalog, project.agentOverride ? project.agentOverride.selection : defaultAgent);
}

export const runFailures = [
  "not-installed",
  "start-failed",
  "start-timeout",
  "signed-out",
  "billing-unclear",
  "option-unavailable",
  "session-lost",
  "usage-limit",
  "token-limit",
  "no-progress",
  "stopped-early",
  "backend-error",
  "workspace-unavailable",
  "connection-lost",
  "attachment-undelivered",
  "runner-setup",
  "tools-missing",
] as const;
/** Fixed codes, so provider messages stay out of the database and the diagnostics. */
export type RunFailure = (typeof runFailures)[number];

/**
 * Why an account check failed. Fixed codes, because everything that an agent says about an account is private.
 * - `account-no-status`: the agent did not say in time who is signed in. The only one that can pass by itself.
 * - `account-not-subscription`: a key, a gateway or another provider.
 * - `account-empty`, `account-unknown-kind`: a status that says nothing, or something that Octave does not know.
 */
export type AccountProblem = "account-no-status" | "account-not-subscription" | "account-empty" | "account-unknown-kind" | "account-signed-out" | "account-request-failed";

/**
 * The file that kept a message from going to a runner. `missing`: it is gone from this Mac. `full`: the disk of the runner has no
 * room. `refused`: the runner could not save it for another reason.
 */
export interface UndeliveredAttachment {
  name: string;
  reason: "missing" | "full" | "refused";
}

/**
 * Why Octave could not install what an agent needs on a runner. `no-download`: nothing came from the internet. `unsupported`: agents
 * cannot run on that system. `full` and `not-writable`: about the disk of the runner. `not-mounted`: the folder in `detail` is not
 * there. `incomplete`: an agent is missing or does not run. `detail` is for the person, and names no account.
 */
export interface RunnerSetupIssue {
  problem: "no-download" | "unsupported" | "full" | "not-writable" | "not-mounted" | "incomplete";
  detail?: string;
}

/**
 * Why an agent on a runner did not start, in its own words, shortened and without account details and keys. `isOutput`: it named no
 * reason, and these are the last lines of its error output. `null`: there were none.
 */
export interface AgentStartError {
  reason: string | null;
  isOutput?: true;
}

/** `streaming`, `waiting` and `stopping` are live. The others are final. */
export type RunStatus = "streaming" | "waiting" | "stopping" | "completed" | "cancelled" | "failed" | "interrupted";

export function isLive(status: RunStatus) {
  return status === "streaming" || status === "waiting" || status === "stopping";
}

/** One model's part of a run, as reported. `null` is unknown, never zero. The categories do not overlap, except for reasoning. */
export interface ModelUsage {
  modelId: string | null;
  /** Without anything that was read from or written to the cache. */
  inputTokens: number | null;
  /** Read from the cache. */
  cachedTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  /** Already a part of `outputTokens`. */
  reasoningTokens: number | null;
  /** Can be more than the categories above, when the backend did not name them all. */
  totalTokens: number | null;
}

/** As reported by the backend. `null` is unknown, never zero. A sum leaves out the models that did not report it. */
export interface RunUsage {
  inputTokens: number | null;
  cachedTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  /** The backend's own price for the whole session so far, not for this run alone. */
  costUsd: number | null;
  /** `null` when there was no breakdown, as for every run before it was kept. */
  models: ModelUsage[] | null;
  /** Set when the turn had several answers and the backend only reported the last one. The others cannot be recovered. */
  leftOut: "earlier-answers" | null;
}

export interface BackgroundCheck {
  id: string;
  command: string;
  output: string;
  started: number;
  ended?: number;
  exitCode?: number;
}

/**
 * Something holds the run up, and Octave goes on by itself. In the first two, the agent has no connection to its provider.
 * - `unsent`: the message has not left Octave, and waits here.
 * - `lost`: it broke while the agent worked.
 * - `slow`: the agent did not confirm its account in time. Octave asks a new one, and gives up after a few times.
 * - `unattached`: Octave was started again and could not reconnect. The agent may still work, so nobody else may.
 */
export interface RunOutage {
  state: "unsent" | "lost" | "slow" | "unattached";
  /** When Octave noticed, as an ISO date. */
  since: string;
}

/**
 * Why Octave did not continue work that ended early.
 * - `delivery-unknown`: nothing shows whether the agent got the message.
 * - `action-unknown`: an action was under way that cannot be checked or safely repeated.
 * - `not-stopped`: the old agent could still be working.
 * - `no-session`: there is nothing that a new agent could continue.
 * - `restart-limit`: the agent ended early again and again.
 */
export const pauseReasons = ["delivery-unknown", "action-unknown", "not-stopped", "no-session", "restart-limit"] as const;
export interface RunPause {
  reason: (typeof pauseReasons)[number];
  /** What was under way, in the words of the agent. */
  actions: string[];
}

export interface Run {
  timing?: { started: number; ended?: number };
  /** Only while the run is live. */
  outage?: RunOutage;
  /** Only for `interrupted`. */
  pause?: RunPause;
  quickReplies?: string[];
  checks?: (BackgroundCheck & { afterEntryId: string })[];
  /** The permission mode of the live implementation connection, independent of later project changes. */
  autoPermissions?: boolean;
  permissionChange?: "pending" | "next-run";
  /** Recent tool updates, newest first. Only available while the run is live. */
  activity?: readonly { id: string; title: string; status: "running" | "completed" | "failed" }[];
  id: string;
  discussionId: string;
  submissionId: string;
  activityCount?: number;
  status: RunStatus;
  /** Only set for `failed`. */
  failure: RunFailure | null;
  /** Only for a failure that came from the account check. */
  accountProblem?: AccountProblem;
  /** Only for `attachment-undelivered`. */
  undelivered?: UndeliveredAttachment;
  /** Only for `runner-setup`. */
  runnerSetup?: RunnerSetupIssue;
  /** Only for an agent on a runner that did not start. */
  startError?: AgentStartError;
  /** The choice this run started with. Later changes to settings never touch it. */
  agent: AgentSelection;
  /** What the backend reported to use instead of its defaults or this choice. */
  effectiveAgent: AgentSelection | null;
  /** The latest total the backend reported for this run. */
  usage: RunUsage | null;
}
