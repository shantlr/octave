import { spawn, type ChildProcess } from "node:child_process";
import type { AccountProblem, OldProgramReason, RunnerFileProblem, ProjectTools, RunnerSetupIssue, RunnerSetupState, ToolProblem } from "@octave/contracts";
import type { AgentRun } from "../agent.ts";
import type { FromRun, ToRun } from "../run-output.ts";

/** A confirmed setup failure. Transport loss and uncertain launches must remain retryable. */
export class RunnerSetupError extends Error {}

/** The runner cannot write: its disk is full or read-only, or belongs to somebody else. */
export class RunnerStorageError extends RunnerSetupError {}

/** Octave could not install Node or the adapters there. Another try goes on with what is missing. */
export class RunnerRuntimeError extends RunnerSetupError {
  readonly issue: RunnerSetupIssue;

  constructor(issue: RunnerSetupIssue, message = "The runner could not be set up: " + issue.problem) {
    super(message);
    this.issue = issue;
  }
}

/** What the repository asks for could not be installed. The person decides whether to go on without it. */
export class ProjectToolsError extends RunnerSetupError {
  constructor() {
    super("A tool of the project is missing");
  }
}

export class RunnerAccountError extends Error {
  readonly problem: AccountProblem;
  constructor(state: Exclude<RunnerSetupState, "verified" | "storage-missing">) {
    super("Subscription check: " + state + ". Nothing was sent.");
    this.problem = state === "signed-out" ? "account-signed-out" :
      state === "other-account" ? "account-not-subscription" :
      state === "signed-in" ? "account-unknown-kind" :
      state === "timeout" ? "account-no-status" : "account-request-failed";
  }
}

export interface Launch {
  id: string;
  session: string;
  command: string;
  setup?: boolean;
}

export interface Status {
  tokens?: number;
  neverStarted?: boolean;
  state: "waiting" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  request?: string;
  exitCode?: number | null;
  events: { sequence: number; text: string; decision?: string }[];
  calls?: { id: string; name: string; input: unknown }[];
  version: string;
}

export type RemoteSide = { mode: string; oid: string; size: number; bytes?: string } | null;
export interface RemoteListing {
  head: string;
  tree: string;
  base: string;
  files: { path: string; version: string; status: "new" | "changed" | "deleted"; original?: RemoteSide; current?: RemoteSide }[];
}

export interface DeliverySnapshot {
  head: string;
  base: string;
  tree: string;
  index: string;
  files: string[];
  mixed: boolean;
}

export type DeliveryRequest =
  | { operation: "export" | "inspect" }
  | { operation: "commit"; head: string; tree: string; index: string; author: { name: string; email: string }; message: string }
  | { operation: "target"; head: string; target: string; pack: string }
  | { operation: "remove"; head: string };

export type DeliveryResponse = (DeliverySnapshot & { pack?: string }) | string | boolean | null;

export type SnapshotFiles = [path: string, mode: "100644" | "100755" | "120000", base64: string][];

export type SharedFiles = Record<string, string>;

/** Where a session is. Fixed when it begins, so a later change of the setting never moves or loses it. */
export interface RunnerPlace {
  runner: string;
  session: string;
  /** Null for the folder of the runner itself. */
  storage: string | null;
}

export type DiscardRequest = { kind: "dropped" } | { kind: "brainstorm"; expected: SharedFiles };
/**
 * `false` while somebody uses the checkout. `changed` when the discussion has files that are not on the Mac. After `removal-failed`,
 * the session is gone, but some of its files could not be deleted.
 */
export type DiscardAnswer = boolean | "changed" | "removal-running" | "removal-failed" | "process-inspection-denied";

/** Without `bytes`, it only asks how much of the file is there. */
export interface AttachmentPart {
  attachment: string;
  name: string;
  size: number;
  digest: string;
  brainstorm: boolean;
  offset?: number;
  bytes?: string;
}

export type AttachmentAnswer = { received: number; complete: boolean } | { problem: "full" | "refused" };

/** A path as the agent of a session wrote it. It can begin with the name of the project. */
export interface RemotePath {
  path: string;
  names: string[];
}

/** What a runner says about a path. Only the worker decides what belongs to the session. */
export interface RemoteLooks {
  place: { kind: "file" | "folder"; path: string; /** The home folder there. */ home: string };
  folder: { files: string[]; folders: string[]; omitted: number };
  /** `bytes` up to the limit, and `head` always has the first ones. Both are Base64. */
  content: { size: number; version: string; head: string; bytes?: string };
  /** `bytes` as above, and another `version` once the file changed. */
  part: { size: number; version: string; bytes: string };
}

export interface LookRange {
  /** The most entries of a folder, or the most bytes of a file. */
  limit: number;
  offset?: number;
  /** Any other state of the file is refused before it is read. */
  version?: string | undefined;
}

export type RemoteRefusal = { problem: RunnerFileProblem };

/** The version of everything that runs agents on a runner, and the files that only Octave has. */
export interface RunnerRuntime {
  manifest: {
    node: { version: string; sha256: Record<"x64" | "arm64", string>; /** Only for tests: another place than nodejs.org. */ from?: string };
    /** `space` as below. */
    mise: { version: string; sha256: Record<"x64" | "arm64", string>; space?: number; /** Only for tests: another place than github.com. */ from?: string };
    adapters: string;
    runner: string;
    /** Bytes that each part takes at least. With less, the runner does not even begin to download. */
    space?: { node: number; adapters: number };
  };
  files: { runner: string; lock: string; /** By package and version, as JSON. */ patches: string };
}

/** `cancelled`: it can never begin any more. `session-lost`: the agent does not have the session that the run goes on with. */
export type RemoteRunState = "started" | "cancelled" | "session-lost";

export interface NewRemoteRun {
  id: string;
  session: string;
  kind: "implementation" | "brainstorm" | "discussion";
  run: AgentRun;
}

export interface RunStream {
  send(message: ToRun): void;
  close(): void;
}

/** Runs an agent with the same program as on this Mac. It works on without Octave, which follows it over one connection. */
export interface AgentRunner {
  /** Installs what is missing, and says where the session is on the runner. */
  prepareAgent(session: string): Promise<{ project: string; workspace: string }>;
  /** Does nothing for a run that began already. */
  startRun(request: NewRemoteRun): Promise<RemoteRunState>;
  runState(id: string): Promise<RemoteRunState | "starting" | null>;
  cancelRun(id: string): Promise<RemoteRunState>;
  /** Removes programs that no agent works with. Resolves to why some of them stay, and `busy` while something is being installed. */
  tidy?(): Promise<(OldProgramReason | "busy")[]>;
  /** `onClosed` is called once, also when there never was a connection. */
  follow(id: string, onMessage: (message: FromRun) => void, onClosed: () => void): RunStream;
}

export interface CommandRunner extends Partial<AgentRunner> {
  /** Installs what the checkout asks for, for its setup command and its agents. `without` has the keys of what the person goes on without. */
  prepareTools?(session: string, without: string[]): Promise<ProjectTools | { failed: ToolProblem[] }>;
  attach?(session: string, part: AttachmentPart): Promise<AttachmentAnswer>;
  look?<Look extends keyof RemoteLooks>(session: string, look: Look, target: RemotePath, range?: LookRange): Promise<RemoteLooks[Look] | RemoteRefusal>;
  /** Writes the whole file to `to`, a new file on this Mac. It is only complete when this resolves without a problem. */
  fetchFile?(session: string, target: RemotePath, to: string, signal: AbortSignal): Promise<RemoteRefusal | { size: number }>;
  discard?(session: string, request: DiscardRequest): Promise<DiscardAnswer>;
  handoff?(session: string, pages: string[]): Promise<boolean>;
  reply?(id: string, call: string, response: { text: string; isError: boolean }): Promise<boolean>;
  brainstorm?(session: string, change?: { expected: SharedFiles; next: SharedFiles }): Promise<SharedFiles | false>;
  snapshot?(session: string): Promise<SnapshotFiles | "too-large" | "unsupported">;
  delivery?(session: string, request: DeliveryRequest): Promise<DeliveryResponse>;
  listing?(session: string, path?: string): Promise<RemoteListing>;
  start(request: Launch): Promise<Status>;
  status(id: string, after?: number): Promise<Status | null>;
  cancel(id: string): Promise<Status>;
}

function empty(state: Status["state"]): Status {
  return { state, version: "local", events: [] };
}

export class LocalCommands implements CommandRunner {
  readonly #runs = new Map<string, { status: Status; child?: ChildProcess }>();
  readonly #cwd: string;

  constructor(cwd: string) {
    this.#cwd = cwd;
  }

  async start({ id, command }: Launch) {
    const existing = this.#runs.get(id);
    if (existing) return structuredClone(existing.status);
    const status = empty("running");
    const child = spawn("/bin/sh", ["-c", command], { cwd: this.#cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    this.#runs.set(id, { child, status });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (text: string) => {
        status.events.push({ sequence: status.events.length + 1, text });
      });
    }
    child.once("error", () => { status.state = "failed"; });
    child.once("close", (code) => {
      if (status.state === "running") status.state = code === 0 ? "completed" : "failed";
      this.#runs.set(id, { status });
    });
    return structuredClone(status);
  }

  async status(id: string, after = 0) {
    const run = this.#runs.get(id);
    return run ? { ...run.status, events: structuredClone(run.status.events.slice(after)) } : null;
  }

  async cancel(id: string) {
    const run = this.#runs.get(id);
    if (!run) this.#runs.set(id, { status: empty("cancelled") });
    else if (run.status.state === "running" && run.child?.pid) {
      try {
        process.kill(-run.child.pid, "SIGKILL");
        run.status.state = "cancelled";
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    return structuredClone(this.#runs.get(id)!.status);
  }
}
