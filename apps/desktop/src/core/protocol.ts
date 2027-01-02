import type { CommandResults, CommitsCommand, CompletionCommand, CoreCommand, FeatureCommand, ImageRequest, ImplementationReadCommand, InspectCommand, MemorySettings, RepositoryPlaceAnswer, RepositoryPlaceQuestion, ReviewReadCommand, RunnerFileProblem, StorageCommand, WorkspaceEvent } from "@octave/contracts";
import type { RunnerAgent, RunnerBuilds, RunnerRequirements, RunnerStorage, RunnerStorageAnswer, SetupReply, SetupRequest } from "@octave/contracts";
import type { TerminalPlaceAnswer, TerminalPlaceQuestion } from "@octave/contracts/terminal";
import type { StartupErrorCode, StartupStage, Step } from "@octave/core";
import type { RunSettings } from "@octave/agent-runner/settings";

/** Private messages between the Electron main process and the core process. */
export interface CoreSettings extends RunSettings {
  backupBeforeMigration?: boolean;
  stepDelay?: number;
  /** Lets a test drive the scripted agent. */
  allowAgentControl: boolean;
  /** Holds the checkouts of all implementations. */
  implementationFolder: string;
  memory?: Partial<MemorySettings>;
  /** Only for tests: how to reach their runner. */
  sshConfig?: string;
}

export interface SetupScript {
  type: "runner-script";
  id: string;
  requirements?: RunnerRequirements;
  /** What each check finds, one after the other. The last one stays. Null while the runner cannot be reached. */
  builds?: (RunnerBuilds | null)[];
  storage?: { now: RunnerStorage; answers: Record<string, RunnerStorageAnswer> };
  steps: Record<RunnerAgent, SetupStep[]> & { system?: SetupStep[] };
}
interface SetupStep {
  action: SetupRequest["action"];
  result: SetupReply;
  ms: number;
}
export type AgentControl = { type:"octie-steps"; runId:string; steps:Step[] } | SetupScript | { type: "deliver" | "disconnect" | "replay-last"; runId: string } | { type: "set-available"; backendId: string; isAvailable: boolean } | { type: "set-next-draft"; steps: Step[] } | { type: "stats" };
export interface AgentStats {
  connections: number;
  answers: number;
  cancellations: number;
  /** Messages that went to a real agent or a recording of one, and requests for the catalog. */
  prompts: number;
  refreshes: number;
  /** The whole request for the last draft of a brief that went to the sample agent. */
  lastDraftRun: string | null;
  lastDraftPrompt: string | null;
}

/** A file of a runner that a person saves. `to` is a new file, which the main process deletes afterwards. */
type FetchQuestion = { type: "session.fetch"; discussionId: string; path: string; to: string } | { type: "session.cancel-fetch"; to: string };
/** What a player needs next of a file of a runner. */
type PartQuestion = { type: "session.part"; discussionId: string; path: string; offset: number; limit: number };
/** Everything the main process can ask the core. */
export type CoreQuestion = import("@octave/contracts").OctieQuestion | StorageCommand | CoreCommand | CompletionCommand | FeatureCommand | CommitsCommand | ImplementationReadCommand | ReviewReadCommand | InspectCommand | TerminalPlaceQuestion | RepositoryPlaceQuestion | { type: "session.source"; discussionId: string; path: string; entryId?: string; image?: ImageRequest } | FetchQuestion | PartQuestion;
export interface CoreAnswers extends CommandResults {
  "session.source": { path: string; identity: string } | { data: string; original: string } | { isOnRunner: true } | { error: string };
  "session.fetch": { path: string; identity: string } | { problem: RunnerFileProblem } | { isCancelled: true } | { /** This Mac has no room for it, for example. */ isUnwritable: true };
  "session.part": { size: number; version: string; bytes: string } | { problem: RunnerFileProblem };
  "session.cancel-fetch": null;
  "terminal.place": TerminalPlaceAnswer;
  "repository.place": RepositoryPlaceAnswer;
}

export type StudioResponse = string | { type: string; data: Uint8Array<ArrayBuffer> } | null;

export type ToCore =
  | { type: "studio"; id: number; revisionId: string; digest: string; path: string }
  | { type: "start"; settings: CoreSettings }
  | { type: "command"; id: number; command: CoreQuestion }
  | { type: "agent-control"; id: number; control: AgentControl }
  /** The first window shows a usable workspace, so work that nobody waits for may begin. */
  | { type: "background" }
  | { type: "stop" };

export type FromCore =
  /** Before `ready`. `step` grows with every piece of work that is done, over all stages. */
  | { type: "progress"; stage: StartupStage; step: number }
  /** Takes commands. Whether a person can work is only known when a window says so. */
  | { type: "ready" }
  | { type: "failed"; code: StartupErrorCode | "unexpected" }
  | { type: "result"; id: number; result: CoreAnswers[CoreQuestion["type"]] | AgentStats | StudioResponse }
  | { type: "error"; id: number; message: string }
  | { type: "event"; event: WorkspaceEvent };
