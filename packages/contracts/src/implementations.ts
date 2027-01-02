import { isBranchRef, type Completion } from "./completion.ts";
import type { AgentSelection, SelectionProblem } from "./agents.ts";
import type { CommandReader } from "./ideas.ts";
import { parseSubmittedPrompt, type SubmittedPrompt } from "./prompts.ts";
import type { RepositoryProblem } from "./review.ts";

export interface Experiment {
  question: string;
  revision: number;
  requirements: string;
  started: boolean;
  finalFindings?: string;
  shares: { submissionId: string; findings: string; note: string }[];
}

export type ExperimentRequest = {
  implementationId: string;
  revision: string;
  action: "save" | "start" | "share";
  text: string;
  entryId: string | null;
  selection: AgentSelection;
};

export function experimentOf(work?: Pick<Implementation, "scope">) {
  return work?.scope.experiment;
}

export type ImplementationScope =
  /** An approved brief, word for word as it was approved. */
  | { type: "brief"; experiment?: Experiment; revisionId: string; number: number; title: string; markdown: string }
  /** A quick fix. The goal is all there is. With `conflict`, Octave wrote the goal: bring this commit of main into the shared branch of a plan. */
  | { type: "goal"; experiment?: Experiment; conflict?: { commit: string }; title: string; markdown: string };

/**
 * The first three work by themselves, and the next five wait for the person.
 * `interrupted`: Octave ended before the agent got anything. `started`: the agent got the scope. From there on, the runs of the discussion tell the rest.
 */
export const implementationStatuses = ["preparing", "setting-up", "starting", "interrupted", "blocked", "setup-failed", "setup-uncertain", "agent-refused", "started"] as const;
export type ImplementationStatus = (typeof implementationStatuses)[number];

/** `uncertain`: Octave ended while the command ran, and nobody knows how far it got. */
export type SetupState = "none" | "waiting" | "running" | "done" | "failed" | "uncertain" | "skipped";

/**
 * What a checkout on a runner works with. `source` is the file that names the version. `skipped`: could not be installed, and the
 * person goes on without it. `machineNode` is the version that applies when `tools` has no Node, and `null` when there is none.
 */
export interface ProjectTools {
  tools: { name: string; version: string; source: string }[];
  skipped: { name: string; version: string }[];
  machineNode: string | null;
}

const toolNames: Record<string, string> = { node: "Node", yarn: "Yarn", bun: "Bun" };
export const nameOfTool = (name: string) => toolNames[name] ?? name;

/**
 * Why Octave could not install a tool on a runner. `unreadable`: the files that name the versions, without a `name`. `detail` is for the
 * person. The same tool in the same version has the same `key`.
 */
export interface ToolProblem {
  key: string;
  name: string;
  version: string;
  problem: "no-download" | "unknown-version" | "full" | "not-writable" | "unreadable" | "failed";
  detail: string;
}

/** Why the checkout cannot be used, or why nothing was sent. `message` is for the person and can have a path in it. */
export interface ImplementationIssue {
  code: string;
  message: string;
  /** Programs observed during the last checkout check, without arguments or paths. */
  processes?: { pid: number; command: string }[];
  /** Only for `tools-missing`. */
  tools?: ToolProblem[];
  /** Only for `base-moved`: where the branch is now. */
  base?: string;
}

/** Work on one repository, in a checkout and a discussion of its own. */
export interface Implementation {
  id: string;
  discussionId: string;
  planningDiscussionId: string | null;
  repositoryId: string;
  repositoryName: string;
  /** The same for all checkouts of one Git repository, whichever project names them. Missing until its own checkout is there. */
  sharedRepositoryId?: string;
  scope: ImplementationScope;
  /** The full name of the local branch that it starts from. */
  baseRef: string;
  /** The commit that the person agreed to. */
  base: string;
  /** The full name of the local branch that it is meant for. `null` for one from before Octave could merge. */
  targetRef: string | null;
  /** Its own branch. `null` until the checkout is there. */
  branch: string | null;
  /** The choice at the launch. The discussion can have another one by now. */
  agent: AgentSelection;
  setupCommand: string | null;
  /** Only on a runner, and only after Octave looked there. */
  tools?: ProjectTools;
  setup: { state: SetupState; exitCode: number | null; /** The end of what it printed. */ output: string };
  status: ImplementationStatus;
  issue: ImplementationIssue | null;
  /** The person gave it up. The checkout, the branch and the discussion stay. */
  isDropped: boolean;
  /** Set as soon as a merge was started. From there on, nothing works in the checkout any more. */
  completion: Completion | null;
}

export function blocksPrompt(issue: ImplementationIssue | null) {
  return issue !== null && issue.code !== "writer-unconfirmed";
}

/** Everything that a person can decide about a launch or a checkout. `continue` looks again and goes on. */
export const implementationChoices = ["continue", "stop-setup", "retry-setup", "skip-setup", "accept-base", "end-processes", "recreate", "accept-checkout", "accept-repository", "writer-stopped", "skip-tools"] as const;
export type ImplementationChoice = (typeof implementationChoices)[number];

const choicesByIssue: Record<string, ImplementationChoice[]> = {
  "base-moved": ["accept-base"],
  "tools-missing": ["continue", "skip-tools"],
  "processes-left": ["end-processes", "continue"],
  "checkout-missing": ["recreate", "continue"],
  removed: ["recreate", "continue"],
  // Nothing is left that could come back.
  discarded: [],
  "checkout-unconfirmed": ["accept-checkout", "continue"],
  "repository-replaced": ["accept-repository", "continue"],
  "writer-unconfirmed": ["continue", "writer-stopped"],
};

/** The first one is the likely one. Empty while Octave works by itself, and when nothing is wrong. */
export function choicesFor({ status, issue, completion }: Pick<Implementation, "status" | "issue"> & Partial<Pick<Implementation, "completion">>): ImplementationChoice[] {
  // Merged work is over. Its checkout may be gone, and nobody needs it back.
  if (completion) return [];
  switch (status) {
    case "preparing":
    case "starting":
      return [];
    case "setting-up":
      return ["stop-setup"];
    case "setup-failed":
    case "setup-uncertain":
      return ["retry-setup", "skip-setup"];
    case "interrupted":
    case "agent-refused":
      return ["continue"];
    case "blocked":
      return choicesByIssue[issue?.code ?? ""] ?? ["continue"];
    case "started":
      return issue ? (choicesByIssue[issue.code] ?? ["continue"]) : [];
  }
}

/** Whether the person can give it another setup command and run that. Only on a runner, where a checkout can be older than its tools. */
export function canSetUp({ status, issue, completion }: Pick<Implementation, "status" | "issue" | "completion">) {
  if (completion) return false;
  return status === "started" ? issue === null || issue.code === "tools-missing" : status === "setup-failed" || status === "setup-uncertain";
}

/** Octave does something for it right now, apart from a run. */
export function isPreparing({ status }: Pick<Implementation, "status">) {
  return status === "preparing" || status === "setting-up" || status === "starting";
}

export interface BaseBranch {
  /** An implementation branch can be a starting point, but cannot receive a merge. */
  canReceive: boolean;
  /** The full name, such as `refs/heads/main`. */
  ref: string;
  name: string;
  commit: string;
  subject: string;
  /** ISO time. */
  committedAt: string;
  /** Checked out in the person's own checkout. */
  isCurrent: boolean;
}

/** What a person has to see before a launch. */
export interface LaunchBase {
  /** The latest first. */
  branches: BaseBranch[];
  /** Files in the person's checkout that differ from its last commit. They stay out. `null` when that is not known. */
  editedFiles: number | null;
  /** What was used for this repository last time. */
  setupCommand: string | null;
}

export type LaunchSource = { type: "brief"; revisionId: string } | { type: "goal"; experiment?: true; /** Only from the core, never from a window. */ conflict?: { commit: string }; goal: string; /** Where the wish came from. */ discussionId: string | null };

export interface LaunchRequest {
  runner?: string;
  /** Made once by the window for each launch that a person means, so a repeated command never starts a second one. */
  launchId: string;
  /** A change to the repository project's default, saved only on a successful launch. */
  autoPermissions?: boolean;
  source: LaunchSource;
  repositoryId: string;
  baseRef: string;
  /** The commit that was on screen. When the branch has moved since then, the person is asked again. */
  base: string;
  /** Where the result is meant to go. Nothing goes there by itself. */
  targetRef?: string;
  selection: AgentSelection;
  setupCommand: string | null;
}

export type ImplementationCommand =
  | ({ type: "implementation.experiment" } & ExperimentRequest)
  | ({ type: "implementation.launch"; prompt?: SubmittedPrompt } & LaunchRequest)
  | { type: "implementation.decide"; implementationId: string; choice: ImplementationChoice }
  /** Runs this setup command in the checkout as it is, and keeps it for later. */
  | { type: "implementation.setup"; implementationId: string; command: string }
  /** Says that the work is given up, or not after all. Changes no file and no branch. */
  | { type: "implementation.drop"; implementationId: string; isDropped: boolean };

/** A transient sample. Command lines may contain private arguments. */
export interface RunningProcess {
  pid: number;
  parent: number;
  name: string;
  seconds: number | null;
  cpu: number | null;
  rssKiB: number | null;
  folder?: string;
  command?: string;
}

/** `script` is `null` for the one that installs the dependencies. `isGuess`: nothing in the repository names the package manager. */
export interface SetupSuggestion { command: string; script: string | null; isGuess?: true }
export type ImplementationReadCommand = { type: "implementation.suggestions"; repositoryId: string } | { type: "implementation.processes"; implementationId: string } | { type: "implementation.look"; repositoryId: string };

/**
 * Why a brief cannot start from the branch that it shares with others. `branch-unsaved`: nobody has confirmed the suggested name.
 * `branch-taken`: a branch with this name exists, and stays as it is. `main-moved`: main is not where it was on screen.
 */
export type SharedBranchProblem = "branch-unsaved" | "branch-taken" | "branch-missing" | "branch-failed" | "main-missing" | "main-moved" | "feature-merging";

export type LaunchResult =
  | { status: "accepted"; discussionId: string; duplicate: boolean }
  | { status: "rejected"; reason: "unknown-brief" | "unknown-discussion" | "unknown-repository" | "launch-conflict" | "storage-unavailable" | "runner-unavailable" | SharedBranchProblem | SelectionProblem };

export interface ImplementationResults {
  "implementation.experiment": { status: "saved" | "stale" | "blocked" };
  "implementation.launch": LaunchResult;
  /** `not-applicable`: something changed since the window was drawn. */
  "implementation.decide": { status: "accepted" } | { status: "rejected"; reason: "unknown-implementation" | "not-applicable" };
  "implementation.setup": { status: "accepted" } | { status: "rejected"; reason: "unknown-implementation" | "not-applicable" | "run-active" };
  "implementation.drop": { status: "accepted" } | { status: "rejected"; reason: "unknown-implementation" | "run-active" };
  "implementation.suggestions": SetupSuggestion[];
  "implementation.processes": RunningProcess[] | null;
  "implementation.look": { status: "found"; base: LaunchBase } | { status: "rejected"; reason: "unknown-repository" | RepositoryProblem };
}

export type ImplementationEvent = { type: "implementation.changed"; implementation: Implementation };

export interface ImplementationBridge {
  experiment(request: ExperimentRequest): Promise<ImplementationResults["implementation.experiment"]>;
  suggestions(repositoryId: string): Promise<SetupSuggestion[]>;
  processes(implementationId: string): Promise<ImplementationResults["implementation.processes"]>;
  look(repositoryId: string): Promise<ImplementationResults["implementation.look"]>;
  /** An accepted launch clears `prompt`, unless something else was written there since. */
  launch(request: LaunchRequest, prompt?: SubmittedPrompt): Promise<LaunchResult>;
  decide(implementationId: string, choice: ImplementationChoice): Promise<ImplementationResults["implementation.decide"]>;
  setUp(implementationId: string, command: string): Promise<ImplementationResults["implementation.setup"]>;
  drop(implementationId: string, isDropped: boolean): Promise<ImplementationResults["implementation.drop"]>;
}

export const maxGoalLength = 4000;
export const maxSetupLength = 2000;

export function isImplementationRead<Command extends { type: string }>(command: Command): command is Extract<Command, ImplementationReadCommand> {
  return command.type === "implementation.suggestions" || command.type === "implementation.look" || command.type === "implementation.processes";
}

export const branchNameOf = (ref: string) => ref.replace(/^refs\/heads\//, "");

/** Undefined when the command belongs to another part of Octave. */
export function parseImplementationCommand(input: Record<string, unknown>, read: CommandReader, parseSelection: (value: unknown) => AgentSelection): ImplementationCommand | ImplementationReadCommand | undefined {
  const id = (name: string) => read.id(input[name], name);
  switch (input["type"]) {
    case "implementation.processes":
      read.fields("implementationId");
      return { type: "implementation.processes", implementationId: id("implementationId") };
    case "implementation.suggestions":
      read.fields("repositoryId");
      return { type: "implementation.suggestions", repositoryId: id("repositoryId") };
    case "implementation.look":
      read.fields("repositoryId");
      return { type: "implementation.look", repositoryId: id("repositoryId") };
    case "implementation.decide": {
      read.fields("implementationId", "choice");
      const choice = implementationChoices.find((option) => option === input["choice"]) ?? read.refuse("Invalid choice");
      return { type: "implementation.decide", implementationId: id("implementationId"), choice };
    }
    case "implementation.setup":
      read.fields("implementationId", "command");
      return { type: "implementation.setup", implementationId: id("implementationId"), command: parseSetup(input["command"], read) ?? read.refuse("Invalid command") };
    case "implementation.experiment": {
      read.fields("implementationId", "revision", "action", "text", "entryId", "selection");
      const action = input["action"];
      if (action !== "save" && action !== "start" && action !== "share") return read.refuse("Invalid experiment action");
      return { type: "implementation.experiment", action, implementationId: id("implementationId"), revision: read.text(input["revision"], "revision"), text: read.text(input["text"], "text").trim(), entryId: input["entryId"] === null ? null : id("entryId"), selection: parseSelection(input["selection"]) };
    }
    case "implementation.drop": {
      read.fields("implementationId", "isDropped");
      const isDropped = input["isDropped"];
      return { type: "implementation.drop", implementationId: id("implementationId"), isDropped: typeof isDropped === "boolean" ? isDropped : read.refuse("Invalid isDropped") };
    }
    case "implementation.launch": {
      read.fields("launchId", "source", "repositoryId", "baseRef", "base", "targetRef", "selection", "setupCommand", "autoPermissions", "prompt", "runner");
      const autoPermissions = input["autoPermissions"];
      if (autoPermissions !== undefined && typeof autoPermissions !== "boolean") return read.refuse("Invalid autoPermissions");
      const { baseRef, base, targetRef } = input;
      if (!isBranchRef(baseRef)) return read.refuse("Invalid baseRef");
      if (targetRef !== undefined && !isBranchRef(targetRef)) return read.refuse("Invalid targetRef");
      if (typeof base !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) return read.refuse("Invalid base");
      return { type: "implementation.launch", launchId: id("launchId"), ...(input["runner"] !== undefined && { runner: id("runner") }), source: parseSource(input["source"], read), repositoryId: id("repositoryId"), baseRef, base, ...(targetRef !== undefined && { targetRef }), selection: parseSelection(input["selection"]), setupCommand: parseSetup(input["setupCommand"], read), ...(autoPermissions !== undefined && { autoPermissions }), ...(input["prompt"] !== undefined && { prompt: parseSubmittedPrompt(input["prompt"], read) }) };
    }
    default:
      return undefined;
  }
}

function parseSource(value: unknown, read: CommandReader): LaunchSource {
  const { type, revisionId, goal, discussionId, experiment } = read.object(value, "type", "revisionId", "goal", "discussionId", "experiment");
  if (experiment !== undefined && (experiment !== true || type !== "goal" || !discussionId)) return read.refuse("Invalid experiment");
  if (type === "brief" && goal === undefined && discussionId === undefined) return { type, revisionId: read.id(revisionId, "revisionId") };
  const text = read.text(goal, "goal").trim();
  if (type !== "goal" || revisionId !== undefined || text === "" || text.length > maxGoalLength) return read.refuse("Invalid source");
  return { type, ...(experiment === true && { experiment }), goal: text, discussionId: discussionId === null ? null : read.id(discussionId, "discussionId") };
}

/** One command line. */
export function parseSetup(value: unknown, read: CommandReader) {
  if (value === null) return null;
  const command = read.text(value, "setupCommand").trim();
  if (command.length > maxSetupLength || /[\r\n]/.test(command)) return read.refuse("Invalid setupCommand");
  return command === "" ? null : command;
}
