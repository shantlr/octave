import { parseTweakCommit } from "./design-tweaks.ts";
import { maxMessageLength, maxNoteLength } from "./limits.ts";
import { attachmentId, validAttachmentName, type Attachment, type AttachmentPreview } from "./attachments.ts";
export * from "./attachments.ts";
export * from "./agents.ts";
export * from "./brief.ts";
export * from "./brief-document.ts";
export * from "./brief-outline.ts";
export * from "./cleanup.ts";
export * from "./limits.ts";
export * from "./comments.ts";
export * from "./commits.ts";
export * from "./completion.ts";
export * from "./design-comments.ts";
export * from "./design-map.ts";
export * from "./design-outline.ts";
export * from "./design-request.ts";
export * from "./design-tweaks.ts";
export * from "./designs.ts";
export * from "./editors.ts";
export * from "./fenced-html.ts";
export * from "./ideas.ts";
export * from "./implementations.ts";
export * from "./inventory.ts";
export * from "./memory.ts";
export * from "./prompts.ts";
export * from "./quota.ts";
export * from "./review.ts";
export * from "./selected-design.ts";
export * from "./plain-line.ts";
export * from "./steering.ts";
export * from "./updates.ts";
export * from "./usage.ts";
import type { AgentCatalog, AgentDefault, AgentSelection, ModelRef, ProjectAgentOverride, Run, SelectionProblem } from "./agents.ts";
import { parseBriefCommand, parseMarkdown, type Brief, type BriefOutline, type BriefBridge, type BriefChange, type BriefCommand, type BriefExportCommand, type BriefResults, type BriefWork } from "./brief.ts";
import { parseCleanupCommand, parseCleanupOverride, type CleanupChange, type CleanupCommand, type CleanupKind, type CleanupOverride, type CleanupTiming, type CleanupWait } from "./cleanup.ts";
import type { PassageComment, SubmittedDraft } from "./comments.ts";
import { parseCommitsCommand, type CommitsBridge, type CommitsCommand, type CommitsResults } from "./commits.ts";
import type { DesignComment } from "./design-comments.ts";
import { parseCompletionCommand, type CompletionBridge, type CompletionCommand, type CompletionResults } from "./completion.ts";
import { maxExportLength, parseDesignsCommand, parseMarkup, parseWantedPicture, type PictureResult, type WantedPicture, type DesignCommentChange, type DesignsBridge, type DesignsChange, type DesignsCommand, type DesignsResults, type DesignsSnapshot, type PhoneSize, type PhoneSizesChange } from "./designs.ts";
import { parseFeatureCommand, type FeatureBranch, type FeatureBridge, type FeatureCommand, type FeatureEvent, type FeatureResults } from "./feature.ts";
import { parseIdeasCommand, type CommandReader, type Idea, type IdeaLink, type IdeasBridge, type IdeasChange, type IdeasCommand, type IdeasResults, type IdeasSnapshot, type ProjectIdeas } from "./ideas.ts";
import { parseSetup, parseImplementationCommand, type Implementation, type ImplementationBridge, type ImplementationCommand, type ImplementationEvent, type ImplementationReadCommand, type ImplementationResults } from "./implementations.ts";
import type { InventoryResult } from "./inventory.ts";
import { parseMemoryCommand, type MemoryBridge, type MemoryChange, type MemoryCommand, type MemoryResults, type MemorySettings } from "./memory.ts";
import { parsePromptCommand, type LoadDraftResult, type PromptBridge, type PromptCommand, type PromptResults } from "./prompts.ts";
import type { AgentQuota } from "./quota.ts";
import { parseReviewCommand, type CodeComment, type FileContent, type ImplementationTurn, type ProjectRepository, type ReviewBridge, type ReviewChange, type ReviewCommand, type ReviewReadCommand, type ReviewResults, type ChooseRepositoryCommand } from "./review.ts";
import { parseEditorCommand, type EditorCommand, type EditorResults, type EditorsBridge } from "./editors.ts";
import type { ResendSteerResult, ResolveSteerResult, Steer, SteerChange, SteerChoice, SteerResult } from "./steering.ts";
import type { UpdateCommand, UpdateResults, UpdatesBridge } from "./updates.ts";
import type { ReplyUsage } from "./usage.ts";

export const scenarioNames = ["empty", "busy-workspace", "project-knowledge", "knowledge-topics", "interrupted-agent", "long-history"] as const;
export type ScenarioName = (typeof scenarioNames)[number];

export function isScenarioName(value: unknown): value is ScenarioName {
  return scenarioNames.includes(value as ScenarioName);
}

export interface Project {
  id: string;
  name: string;
  color: string;
  agentOverride: ProjectAgentOverride;
  /** Absent keeps repository defaults. Empty explicitly disables setup. */
  setupCommand?: string;
  autoPermissions?: boolean;
  /** Missing when the project follows the choice for all projects. */
  cleanup?: CleanupOverride;
}

export const projectColors = ["#6d5bd0", "#2f9482", "#c96f4a", "#9460ab", "#4f79bd", "#cb5f85"] as const;

export interface Focus {
  mainId: string;
  question: string;
  finished?: { submissionId: string; summary: string };
}

export interface Discussion {
  octie?: import("./octies.ts").OctieRun;
  /** Omitted for discussions that execute on this Mac. */
  runnerId?: string;
  focus?: Focus;
  /** Written before comments on questions went into the draft. They are only shown. */
  questionNotes?: { question: string; text: string }[];
  id: string;
  title: string;
  /** The first message will replace this title. */
  isTitleProvisional: boolean;
  homeProjectId: string;
  linkedProjectIds: string[];
  /** Linked projects explicitly shared for repository research. */
  researchProjectIds?: string[];
  /** ISO time. A closed discussion keeps everything and only leaves the sidebar. */
  closedAt: string | null;
  /** Chosen for this discussion. `null` follows the project, then the global default. */
  agent: AgentSelection | null;
  /** What the user wants to remember on returning. Only the user sees it, never an agent. Missing when there is none. */
  note?: string;
}

/** Something the user settled. Withdrawing keeps the record. */
export interface DecisionRecord {
  id: string;
  discussionId: string;
  /** The message it came from. `null` when the user wrote it down directly. */
  sourceEntryId: string | null;
  text: string;
  rationale: string;
  status: "active" | "withdrawn";
}

export interface Entry {
  id: string;
  discussionId: string;
  runId: string;
  role: "user" | "agent" | "peer";
  text: string;
}

export type Decision = "allow" | "allow-session" | "deny";
/** `blocked` was refused by Octave itself, and nobody was asked. */
export type RequestStatus = "pending" | "allowed" | "denied" | "expired" | "blocked";

export interface PermissionRequest {
  /** The entry immediately before the request. Older histories lack this position. */
  afterEntryId?: string | null;
  id: string;
  runId: string;
  discussionId: string;
  title: string;
  detail: string;
  status: RequestStatus;
  sessionApproval?: "available" | "granted" | null;
  /** The command would run without the sandbox of its agent. */
  outsideSandbox?: true;
}

export const sidebarWidths = { min: 200, max: 420, initial: 246 } as const;
/** Beside the commits of a project. Without a chosen width, it depends on the room there is. */
export const commitDetailsWidths = { min: 242, max: 1200 } as const;
/** The file pane, and the tree that it has for a folder. */
export const filePaneWidths = { pane: { min: 280, max: 4096 }, tree: { min: 140, max: 480, initial: 200 } } as const;
export type FilePanePart = keyof typeof filePaneWidths;
/** One width for everything that the pane of an experiment shows. Without a chosen one, it depends on the window. */
export const experimentPaneWidths = { min: 280, max: 4096 } as const;

/** Whole runs, oldest first, so a question is never separated from its reply. */
export interface HistoryPage {
  runs: Run[];
  entries: Entry[];
  requests: PermissionRequest[];
  /** Pass it on to get the page before this one. `null` at the beginning of the discussion. */
  older: number | null;
}

export const maxHistoryQuery = 256;

/** The first message of a session, as it was sent. */
export interface HistoryTopic {
  discussionId: string;
  /** The goal of its brief or its work. */
  goal?: string;
  /** The first message. Only without a goal. */
  opening?: string;
}

/** The first message with all words of a search, for each session that has one. */
export interface HistoryMatch {
  discussionId: string;
  entryId: string;
  /** The text around the place where most of the words are close to each other, in order. */
  passage: { text: string; isMatch: boolean }[];
}

/** Everything a window needs. Events with a higher sequence continue from here. */
export interface RunnerPreference {
  projectId: string | null;
  mode: "discussion" | "implementation";
  runner: string;
}

export function effectiveRunner(preferences: RunnerPreference[] = [], projectId: string | null, mode: RunnerPreference["mode"], override?: string) {
  const choice = (project: string | null) => preferences.find(item => item.projectId === project && item.mode === mode)?.runner;
  return override ?? choice(projectId) ?? choice(null) ?? "local";
}

export interface RunnerMachine {
  id: string;
  name: string;
  host: string;
  enabled: boolean;
  /** Where new sessions keep their data on the runner. Without it, they use the folder of the runner itself. */
  storage?: string;
}

export interface RunnerDisk {
  /** Null for the system disk. */
  mount: string | null;
  /** What Octave would use there. */
  folder: string;
  /** Bytes that the account of the runner can still use. */
  free: number;
}
/**
 * What an earlier storage setting or version of Octave installed on a runner. `agent`: one still works with it. `process` and `hidden`:
 * a process uses it, or keeps to itself what it uses. `copy`: the new copy does not work. `delete`: deleting it failed. `next-start`:
 * nothing newer is installed yet. `soon`: nothing is in the way any more.
 */
export interface OldProgram {
  /** Such as `cli-claude` or `node-24.24.0`. */
  name: string;
  folder: string;
  /** In bytes. */
  size: number;
  reason: OldProgramReason;
  /** The process, or what went wrong. */
  detail?: string;
}
export type OldProgramReason = "agent" | "process" | "hidden" | "copy" | "delete" | "next-start" | "soon";

export interface RunnerStorage {
  folder: string;
  mount: string | null;
  /** Null while the folder is not there, such as when its disk is not mounted. */
  free: number | null;
  /** The one with the most space first. */
  disks: RunnerDisk[];
  /** Missing right after another folder was chosen. */
  oldPrograms?: OldProgram[];
}
export type RunnerStorageProblem = "invalid" | "not-mounted" | "not-writable" | "not-folder" | "read-only" | "full" | "unsupported" | "offline";
/** `detail` is the mount point of a missing disk, or the account that cannot write. */
export type RunnerStorageAnswer = { status: "accepted"; storage: RunnerStorage } | { status: "rejected"; reason: RunnerStorageProblem; detail?: string };

/** Below this, the storage setting of a runner warns. */
export const lowRunnerSpace = 5 * 1024 ** 3;

export const isRunnerFolder = (folder: string) => folder.length <= 1024 && /^(?:\/|~\/)[^/]/.test(folder) && !/\p{Cc}/u.test(folder);

export type RunnerAgent = "codex" | "claude";
export type RunnerSetupState = "missing" | "needs-npm" | "install-failed" | "check-failed" | "other-account" | "signed-out" | "signed-in" | "verified" | "timeout" | "storage-missing";
export type SetupReply = { state: RunnerSetupState | "offline" | "terminal" | "closed"; output?: string };
export interface SetupRequest {
  id: string;
  agent: RunnerAgent | "system";
  packages?: RunnerPackage[];
  session: string;
  action: "check" | "install" | "login" | "read" | "input" | "close";
  input?: string;
}

export const machinePackages = ["python3", "git", "npm"] as const;
export const claudePackages = ["bubblewrap", "socat", "ripgrep"] as const;
/** Only for projects that need them. The person chooses each group in the setup of a runner, and nowhere else. */
export const buildPackages = {
  native: ["make", "g++"],
  electron: ["xvfb", "xauth", "libgtk-3-0", "libnss3", "libgbm1", "libasound2"],
} as const;
export type BuildGroup = keyof typeof buildPackages;
export type RunnerPackage = typeof machinePackages[number] | typeof claudePackages[number] | typeof buildPackages[BuildGroup][number];
export interface RunnerRequirements {
  forClaude?: boolean;
  missing: RunnerPackage[];
  installer: "apt" | "no-sudo" | "manual";
}
/** What is missing for each group. Nothing else on the runner depends on it. */
export interface RunnerBuilds {
  missing: Record<BuildGroup, RunnerPackage[]>;
  installer: RunnerRequirements["installer"];
  /** Such as "Debian GNU/Linux 12 (bookworm)". Missing when the machine does not say. */
  system?: string;
}
export interface RunnerProbe {
  requirements?: RunnerRequirements;
  builds?: RunnerBuilds;
  codex: boolean;
  claude: boolean;
}

/** The sidebar repeats at most this many sessions above the projects. */
export const recentSessionLimit = 8;

/** What a window shows. Without one, a snapshot has everything, for tools and tests. */
export interface WorkspaceView {
  /** Discussions on screen. Their threads, and the discussion that planned them, come along. */
  opened: string[];
  /** Projects whose Ideas are on screen. */
  ideas: string[];
  /** Discussions whose saved drafts are needed. */
  drafts: string[];
  /** The last event that the window has. Says which discussions got a reply since. */
  since?: number;
}

/** What belongs to single discussions, and is only read for those that somebody opens. */
export interface DiscussionDetails {
  /** Open discussions with a damaged record. Their messages are missing here, and are still saved. */
  unreadable?: string[];
  /** Where older history continues. Missing for discussions whose messages were not read. */
  older: Record<string, number | null>;
  entries: Entry[];
  runs: Run[];
  requests: PermissionRequest[];
  /** Those that are not sent yet, also of closed discussions. */
  comments: PassageComment[];
  /** Comments on code that belong to a draft. */
  codeComments: CodeComment[];
  /** Comments on mockups that belong to a draft, oldest first. */
  designComments: DesignComment[];
  /** What the replies of implementations changed, oldest first. */
  turns: ImplementationTurn[];
  decisions: DecisionRecord[];
  briefs: Record<string, Brief>;
  briefWork: BriefWork;
  designs: DesignsSnapshot;
}

/** Everything of some discussions as it was after the event `sequence`. Newer events have to follow. */
export interface DiscussionContent extends DiscussionDetails {
  sequence: number;
  /** Whose details are complete here. Only those in `older` have their messages as well. */
  details: string[];
  /** The text of the scope, by implementation. */
  scopes: Record<string, string>;
  /** The notes that started these discussions, and those that were saved from them. */
  notes: Idea[];
  links: IdeaLink[];
}

export interface WorkspaceSnapshot extends DiscussionDetails {
  runners?: RunnerMachine[];
  runnerPreferences?: RunnerPreference[];
  sequence: number;
  projects: Project[];
  discussions: Discussion[];
  /** Whose details are here. Missing when nothing was left out. */
  details?: string[];
  /** Projects whose Ideas are here. Missing when nothing was left out. */
  ideasOf?: string[];
  /** How far the briefs of the other open discussions are. Missing for one without briefs, and `null` for one that cannot be read. */
  outlines?: Record<string, BriefOutline | null>;
  /** Discussions in which a brief is being drafted right now, when their details can be missing. */
  drafting?: string[];
  /** Discussions that got a reply after `since`. */
  replied?: string[];
  drafts: Record<string, string>;
  repositories: ProjectRepository[];
  /** Oldest first. The text of a scope is empty while the details of its discussion are missing. */
  implementations: Implementation[];
  /** The shared branches that exist, one for each plan that has one. */
  features: FeatureBranch[];
  /** Messages to working agents that are not part of a discussion, oldest first. */
  steers: Steer[];
  /** The last word of each agent about its subscription. Missing for one that never gave any. */
  quotas: AgentQuota[];
  ideas: IdeasSnapshot;
  sidebarWidth: number;
  /** One for all projects. Null until the person chooses one. */
  commitDetailsWidth: number | null;
  /** Without a chosen width, the pane depends on the window. */
  filePaneWidths: { pane: number | null; tree: number };
  /** Null until the person chooses one, and again after a reset. */
  experimentPaneWidth: number | null;
  sidebarOrders?: Record<string, string[]>;
  /** The open sessions that the person wrote to last, in the order of their rows. A thread counts for its discussion. */
  recentSessions: string[];
  catalog: AgentCatalog;
  defaultAgent: AgentDefault;
  /** Kept at the top of every model picker, oldest first. Also those that no agent offers at the moment. */
  pinnedModels: ModelRef[];
  /** For phone previews in the Studio, newest first. */
  phoneSizes: PhoneSize[];
  memorySettings: MemorySettings;
  /** For all projects without a choice of their own. */
  cleanupTiming: CleanupTiming;
  /** The saved choice, also while merged branches are never deleted. */
  cleansDropped: boolean;
}

export type WorkspaceChange =
  | { type: "runners.changed"; runners: RunnerMachine[] }
  | { type: "runner-preferences.changed"; preferences: RunnerPreference[] }
  | { type: "entry.added"; entry: Entry }
  | { type: "entry.appended"; entryId: string; discussionId: string; text: string }
  | { type: "run.changed"; run: Run }
  | { type: "request.changed"; request: PermissionRequest }
  | { type: "catalog.changed"; catalog: AgentCatalog }
  | { type: "project.changed"; project: Project }
  /** Every project, in the order that was saved. */
  | { type: "projects.ordered"; projectIds: string[] }
  | { type: "recent-sessions.changed"; discussionIds: string[] }
  | { type: "discussion.changed"; discussion: Discussion; placement?: "first" | "last" }
  | { type: "decision.changed"; decision: DecisionRecord }
  | { type: "comment.changed"; comment: PassageComment }
  /** Removed by the user, or sent. Also those on code and on mockups. */
  | { type: "comments.removed"; commentIds: string[] }
  | { type: "default-agent.changed"; defaultAgent: AgentDefault }
  | { type: "pinned-models.changed"; pinnedModels: ModelRef[] }
  | { type: "quota.changed"; quota: AgentQuota }
  /** The agent said what its session has. Read it with `inventory.get`. */
  | { type: "inventory.changed"; discussionId: string }
  | SteerChange
  | IdeasChange
  | BriefChange
  | DesignsChange
  | DesignCommentChange
  | PhoneSizesChange
  | ReviewChange
  | MemoryChange
  | CleanupChange
  | FeatureEvent
  | ImplementationEvent;

export type WorkspaceEvent = WorkspaceChange & { sequence: number };

/** Safe to display and log. Never add a path here. */
export interface InstanceSummary {
  profileId: string;
  profileKind: ProfileKind;
  buildRevision?: string;
  /** An installed app that knows the checkout it was built from can build itself again. */
  canUpdate?: boolean;
  branch: string;
  launchId: string;
  scenario: ScenarioName;
  electronVersion: string;
}

export const profileKinds = ["development", "test", "personal"] as const;
export type ProfileKind = (typeof profileKinds)[number];

export type SubmitResult =
  | { status: "accepted"; runId: string; duplicate: boolean; /** It waits behind other messages. `runId` is the run before it. */ isQueued?: true }
  | { status: "rejected"; reason: "unknown-discussion" | "discussion-closed" | /** What was said there cannot be read, so an agent would miss it. */ "discussion-unreadable" | "run-active" | "submission-conflict" | /** The part of the mockup that it commits is settled already, or gone. */ "part-settled" | "workspace-unavailable" | /** Project knowledge kept changing, so nothing was saved or sent. */ "knowledge-changed" | SelectionProblem }
  /** A new agent session gets every active decision whole, and these need more characters than the limit allows. Nothing was saved or sent. */
  | { status: "rejected"; reason: "decisions-too-long"; characters: number; limit: number };

export type CancelResult = { status: "accepted" } | { status: "rejected"; reason: "unknown-run" | "already-finished" | /** Octave cannot reach the agent. */ "unreachable" };

export type AnswerResult =
  | { status: "accepted" }
  | { status: "rejected"; reason: "unknown-request" | "unsupported-decision" | "already-answered" | "expired" };

export type ChangeResult<Reason extends string = never> = { status: "accepted" } | { status: "rejected"; reason: Reason };

export type HistoryResult = { status: "loaded"; page: HistoryPage } | { status: "rejected"; reason: "unknown-discussion" | "unreadable" };

export type UsageResult = { status: "loaded"; usage: ReplyUsage } | { status: "rejected"; reason: "unknown-run" };

export type SaveDraftResult = { status: "saved" } | { status: "rejected"; reason: "unknown-discussion" };

export * from "./octies.ts";
import { type GlobalOctie, type OctieBudget, validSchedule, type Library, type OctieTemplate, type Overrides, type Schedule } from "./octies.ts";

export type CoreCommand =
  | { type: "octies.global"; config: GlobalOctie }
  | { type: "octies.budget"; budget: OctieBudget }
  | { type: "octies.continue"; discussionId: string }
  | { type: "octies.read"; discussionId: string }
  | { type: "octies.get" }
  | { type: "octies.save"; template: OctieTemplate }
  | { type: "octies.assign"; projectId: string; templateId: string; overrides: Overrides }
  | { type: "runner.add"; name: string; host: string }
  | ({ type: "runner.prefer" } & RunnerPreference)
  | { type: "runner.enable"; id: string; enabled: boolean }
  | { type: "runner.check"; id: string }
  | { type: "runner.storage"; id: string }
  | { type: "runner.save-storage"; id: string; folder: string }
  | ({ type: "runner.setup" } & SetupRequest)
  | { type: "workspace.get"; view?: WorkspaceView }
  | { type: "discussion.get"; discussionId: string }
  /** Open discussions without any work in them, so that a new one is not needed. Their drafts can have words. */
  | { type: "discussion.unused"; projectId: string }
  | { type: "ideas.get"; projectId: string }
  | { type: "draft.get"; discussionId: string }
  | { type: "draft.save"; discussionId: string; text: string }
  | { type: "message.submit"; discussionId: string; submissionId: string; text: string; selection: AgentSelection; /** Without it, the text itself was the draft. */ draft?: SubmittedDraft }
  /** Goes to the run that works, and never starts one by itself. */
  | { type: "message.steer"; discussionId: string; runId: string; submissionId: string; text: string; draft: SubmittedDraft }
  | { type: "steer.resolve"; steerId: string; choice: SteerChoice }
  /** The selection only counts when the message starts a run. */
  | { type: "steer.resend"; steerId: string; selection: AgentSelection | null }
  | { type: "run.cancel"; runId: string }
  | { type: "catalog.refresh"; /** The user asked for a check, so a recent one does not count. */ force?: true }
  | { type: "request.answer"; runId: string; requestId: string; decision: Decision }
  | { type: "sidebar.order"; projectId: string; discussionIds: string[] }
  /** The first of all projects comes first. Those that are missing follow in their order. */
  | { type: "projects.order"; projectIds: string[] }
  | { type: "sidebar.resize"; width: number }
  | { type: "commit-details.resize"; width: number }
  | { type: "file-pane.resize"; part: FilePanePart; width: number }
  | { type: "experiment-pane.resize"; width: number | null }
  | { type: "history.get"; discussionId: string; before: number | null }
  | { type: "history.firstPrompt"; discussionId: string }
  /** What each of these discussions was about. */
  | { type: "history.topics"; discussionIds: string[] }
  /** What an implementation had to do. */
  | { type: "history.scope"; implementationId: string }
  /** Covers every session that the History tab of the project can list, and can have others as well. */
  | { type: "history.search"; projectId: string; query: string }
  | { type: "activity.list"; runId: string }
  | { type: "activity.detail"; runId: string; actionId: string }
  | { type: "usage.history" }
  | { type: "usage.get"; runId: string }
  /** What the current session of this agent has. Never answers with the session of another agent. */
  | { type: "inventory.get"; discussionId: string; backendId: string }
  /** New IDs come from the window, so a repeated command cannot create a second record. */
  | { type: "project.create"; projectId: string; discussionId: string; name: string; color: string; agentOverride: ProjectAgentOverride }
  | { type: "project.permissions"; projectId: string; auto: boolean; runId?: string }
  | { type: "project.update"; projectId: string; name: string; color: string; agentOverride: ProjectAgentOverride; setupCommand?: string; /** Replaces the choices of the project. Without it, they stay. */ cleanup?: CleanupOverride }
  | { type: "discussion.create"; focus?: Focus; discussionId: string; projectId: string; title?: string; runner?: string }
  | { type: "discussion.rename"; discussionId: string; title: string }
  /** Replaces the note. Empty text removes it. */
  | { type: "discussion.note"; discussionId: string; note: string }
  | { type: "discussion.close"; discussionId: string; childIds?: string[] }
  | { type: "discussion.reopen"; discussionId: string }
  | { type: "discussion.link"; discussionId: string; projectIds: string[]; researchProjectIds?: string[] }
  | { type: "discussion.choose-agent"; discussionId: string; agent: AgentSelection | null }
  | { type: "default-agent.save"; agent: AgentDefault }
  /** Discussions that followed a default with this agent keep it when it is turned off. */
  | { type: "agent.set-enabled"; backendId: string; isEnabled: boolean }
  | { type: "model.pin"; model: ModelRef; isPinned: boolean }
  | { type: "decision.save"; decision: DecisionRecord }
  | { type: "comment.save"; comment: PassageComment }
  | { type: "comment.remove"; discussionId: string; commentId: string }
  | PromptCommand
  | BriefCommand
  | IdeasCommand
  | DesignsCommand
  | ReviewCommand
  | MemoryCommand
  | CleanupCommand
  | ImplementationCommand;

/** What is read and saved without a click. */
export const maxImageBytes = 10 * 1024 * 1024;
/** For an image that the person opens. Above it, they decide each time. */
export const maxOpenedImageBytes = 50 * 1024 * 1024;
/** Also with a decision. As Base64, more does not fit into one string. */
export const maxImageBytesOnce = 375 * 1024 * 1024;

export type StorageCommand = { type: "storage.inspect" } | { type: "storage.cleanup" };
export type StorageUsage = { discussions: number; archives: number; database: number; eligible: number; /** Merged branches that a cleanup would delete now. */ branches: number; /** Dropped implementations that have waited long enough. */ dropped: number };
export type CleanupReport = StorageUsage & { deletedBranches: number; /** Only those that are gone completely. */ deletedDropped: number };
/** With `image: "retry"`, the file itself is meant, and not the image that was saved with the message. */
export type SessionFile = Extract<ReviewReadCommand, { type: "review.preview" }> | { type: "attachment.load"; attachmentId: string; name: string };
type FileAction = { type: "session.file"; action: "download" | "cancel" | "video" | "reveal"; file: SessionFile };
/** What the first complete screen of a window is. */
export type WindowContent = "workspace" | "error";

export interface OctieQuestion { type: "octie.ask"; text: string; selection: AgentSelection }
export type Command = OctieQuestion | FileAction | StorageCommand | UpdateCommand | EditorCommand | CoreCommand | ImplementationReadCommand | CompletionCommand | FeatureCommand | CommitsCommand | ReviewReadCommand | ChooseRepositoryCommand | { type: "instance.summary" } | { type: "window.ready"; shows: WindowContent } | { type: "attachment.save"; name: string; bytes: Uint8Array } | { type: "attachment.load"; attachmentId: string; name: string } | { type: "attachment.preview"; attachmentId: string; name: string } | { type: "text.copy"; text: string } | { type: "link.open"; address: string } | { type: "image.export"; fileName: string; data: string } | { type: "brief.export"; fileName: string; text: string } | { type: "design.export"; fileName: string; html: string } | { type: "design.picture"; wanted: WantedPicture } | BriefExportCommand;

export interface CommandResults extends PromptResults, IdeasResults, BriefResults, DesignsResults, ReviewResults, CommitsResults, MemoryResults, ImplementationResults, CompletionResults, FeatureResults, UpdateResults, EditorResults {
  "storage.inspect": StorageUsage;
  "storage.cleanup": CleanupReport;
  "cleanup.save": ChangeResult;
  "cleanup.include-dropped": ChangeResult;
  "workspace.get": WorkspaceSnapshot;
  "discussion.get": DiscussionContent | null;
  "discussion.unused": string[];
  "ideas.get": ProjectIdeas;
  "octies.global": Library;
  "octies.budget": Library;
  "octies.continue": boolean;
  "octies.read": boolean;
  "octies.get": Library;
  "octies.save": Library;
  "octies.assign": Library;
  "octie.ask": string;
  "draft.get": LoadDraftResult;
  "draft.save": SaveDraftResult;
  "message.submit": SubmitResult;
  "message.steer": SteerResult;
  "steer.resolve": ResolveSteerResult;
  "steer.resend": ResendSteerResult;
  "run.cancel": CancelResult;
  "catalog.refresh": null;
  "runner.add": ChangeResult<"duplicate-runner">;
  "runner.prefer": ChangeResult<"unknown-project" | "unknown-runner">;
  "runner.enable": ChangeResult<"unknown-runner">;
  "runner.check": RunnerProbe | null;
  "runner.storage": RunnerStorage | null;
  "runner.save-storage": RunnerStorageAnswer;
  "runner.setup": SetupReply;
  "request.answer": AnswerResult;
  "sidebar.order": null;
  "projects.order": { status: "accepted" };
  "sidebar.resize": null;
  "commit-details.resize": null;
  "file-pane.resize": null;
  "experiment-pane.resize": null;
  "history.get": HistoryResult;
  "history.firstPrompt": string | null;
  "history.topics": HistoryTopic[];
  "history.scope": string | null;
  "history.search": HistoryMatch[];
  "activity.list": NonNullable<Run["activity"]>;
  "activity.detail": string | null;
  "usage.history": import("./usage.ts").UsagePoint[];
  "usage.get": UsageResult;
  "inventory.get": InventoryResult;
  "project.create": ChangeResult<"id-conflict">;
  "project.permissions": ChangeResult<"unknown-project">;
  "project.update": ChangeResult<"unknown-project">;
  "discussion.create": ChangeResult<"unknown-project" | "id-conflict" | "runner-unavailable">;
  "discussion.rename": ChangeResult<"unknown-discussion">;
  "discussion.note": ChangeResult<"unknown-discussion">;
  "discussion.close": ChangeResult<"unknown-discussion" | "run-active" | "draft-active">;
  "discussion.reopen": ChangeResult<"unknown-discussion">;
  "discussion.link": ChangeResult<"unknown-discussion" | "unknown-project">;
  "discussion.choose-agent": ChangeResult<"unknown-discussion">;
  "default-agent.save": ChangeResult<"agent-off">;
  "agent.set-enabled": ChangeResult<"unknown-agent">;
  "model.pin": ChangeResult;
  "decision.save": ChangeResult<"unknown-discussion" | "unknown-source">;
  "comment.save": ChangeResult<"unknown-discussion" | "unknown-source" | "already-sent">;
  "comment.remove": ChangeResult<"unknown-discussion">;
  "instance.summary": InstanceSummary;
  "window.ready": null;
  "attachment.save": Attachment;
  "session.file": { error: string } | { url: string } | { saved: boolean } | { revealed: true };
  "attachment.load": FileContent;
  "attachment.preview": AttachmentPreview;
  "text.copy": null;
  "link.open": { status: "opened" | "failed" };
  "image.export": { status: "saved" | "cancelled" | "failed" };
  "brief.export": { status: "saved" | "cancelled" | "failed" };
  "design.export": { status: "saved" | "cancelled" | "failed" };
  "design.picture": PictureResult;
}

/** The only object the renderer receives from the preload script. */
export interface NotificationSettings {
  completed: boolean;
  attention: boolean;
}

export interface OctaveBridge {
  notifications(settings?: NotificationSettings): Promise<NotificationSettings | null>;
  onNotification(listener: (discussionId: string) => void): () => void;
  /** Escape in a mockup without scripts. */
  onPageEscape(listener: () => void): () => void;
  /** The key that expands the Studio, in any mockup. */
  onPageExpand(listener: () => void): () => void;
  getInstance(): Promise<InstanceSummary>;
  storage(): Promise<StorageUsage>;
  cleanUpStorage(): Promise<CleanupReport>;
  saveCleanupTiming(kind: CleanupKind, wait: CleanupWait): Promise<CommandResults["cleanup.save"]>;
  includeDropped(isIncluded: boolean): Promise<CommandResults["cleanup.include-dropped"]>;
  getWorkspace(view?: WorkspaceView): Promise<WorkspaceSnapshot>;
  /** `null` for an unknown discussion. */
  getDiscussion(discussionId: string): Promise<DiscussionContent | null>;
  findUnused(projectId: string): Promise<string[]>;
  configureGlobal(config: GlobalOctie): Promise<Library>;
  setOctieBudget(budget: OctieBudget): Promise<Library>;
  continueOctie(discussionId: string): Promise<boolean>;
  readOctie(discussionId: string): Promise<boolean>;
  octies(): Promise<Library>;
  saveOctie(template: OctieTemplate): Promise<Library>;
  assignOctie(projectId: string, templateId: string, overrides: Overrides): Promise<Library>;
  askOctie(text: string, selection: AgentSelection): Promise<string>;
  getDraft(discussionId: string): Promise<LoadDraftResult>;
  saveDraft(discussionId: string, text: string): Promise<SaveDraftResult>;
  /** What is written in a dialog, before there is a session for it. */
  prompts: PromptBridge;
  submitMessage(discussionId: string, submissionId: string, text: string, selection: AgentSelection, draft?: SubmittedDraft): Promise<SubmitResult>;
  /** `submissionId` stays the same when an answer got lost and the same message is given again. */
  steerRun(discussionId: string, runId: string, submissionId: string, text: string, draft: SubmittedDraft): Promise<SteerResult>;
  resolveSteer(steerId: string, choice: SteerChoice): Promise<ResolveSteerResult>;
  resendSteer(steerId: string, selection: AgentSelection | null): Promise<ResendSteerResult>;
  cancelRun(runId: string): Promise<CancelResult>;
  /** Resolves when every agent has been checked. Relies on a recent check that found an agent available, unless `force` is set. */
  refreshCatalog(force?: true): Promise<null>;
  addRunner(name: string, host: string): Promise<CommandResults["runner.add"]>;
  preferRunner(preference: RunnerPreference): Promise<CommandResults["runner.prefer"]>;
  enableRunner(id: string, enabled: boolean): Promise<CommandResults["runner.enable"]>;
  checkRunner(id: string): Promise<CommandResults["runner.check"]>;
  runnerStorage(id: string): Promise<CommandResults["runner.storage"]>;
  saveRunnerStorage(id: string, folder: string): Promise<CommandResults["runner.save-storage"]>;
  setupRunner(request: SetupRequest): Promise<SetupReply>;
  answerRequest(runId: string, requestId: string, decision: Decision): Promise<AnswerResult>;
  saveSidebarOrder(projectId: string, discussionIds: string[]): Promise<null>;
  saveProjectOrder(projectIds: string[]): Promise<CommandResults["projects.order"]>;
  saveSidebarWidth(width: number): Promise<null>;
  saveCommitDetailsWidth(width: number): Promise<null>;
  saveFilePaneWidth(part: FilePanePart, width: number): Promise<null>;
  /** Null goes back to the width that depends on the window. */
  saveExperimentPaneWidth(width: number | null): Promise<null>;
  getHistory(discussionId: string, before: number | null): Promise<HistoryResult>;
  getFirstPrompt(discussionId: string): Promise<string | null>;
  getHistoryTopics(discussionIds: string[]): Promise<HistoryTopic[]>;
  getHistoryScope(implementationId: string): Promise<string | null>;
  searchHistory(projectId: string, query: string): Promise<HistoryMatch[]>;
  listActivity(runId: string): Promise<NonNullable<Run["activity"]>>;
  activityDetail(runId: string, actionId: string): Promise<string | null>;
  usageHistory(): Promise<CommandResults["usage.history"]>;
  getUsage(runId: string): Promise<UsageResult>;
  getInventory(discussionId: string, backendId: string): Promise<InventoryResult>;
  createProject(project: Project, discussionId: string): Promise<CommandResults["project.create"]>;
  setProjectPermissions(projectId: string, auto: boolean, runId?: string): Promise<CommandResults["project.permissions"]>;
  updateProject(project: Project): Promise<CommandResults["project.update"]>;
  createDiscussion(discussionId: string, projectId: string, title?: string, focus?: Focus, runner?: string): Promise<CommandResults["discussion.create"]>;
  renameDiscussion(discussionId: string, title: string): Promise<CommandResults["discussion.rename"]>;
  saveSessionNote(discussionId: string, note: string): Promise<CommandResults["discussion.note"]>;
  closeDiscussion(discussionId: string, childIds?: string[]): Promise<CommandResults["discussion.close"]>;
  reopenDiscussion(discussionId: string): Promise<CommandResults["discussion.reopen"]>;
  linkDiscussion(discussionId: string, projectIds: string[], researchProjectIds?: string[]): Promise<CommandResults["discussion.link"]>;
  chooseAgent(discussionId: string, agent: AgentSelection | null): Promise<CommandResults["discussion.choose-agent"]>;
  saveDefaultAgent(agent: AgentDefault): Promise<CommandResults["default-agent.save"]>;
  setAgentEnabled(backendId: string, isEnabled: boolean): Promise<CommandResults["agent.set-enabled"]>;
  pinModel(model: ModelRef, isPinned: boolean): Promise<CommandResults["model.pin"]>;
  saveDecision(decision: DecisionRecord): Promise<CommandResults["decision.save"]>;
  saveComment(comment: PassageComment): Promise<CommandResults["comment.save"]>;
  removeComment(discussionId: string, commentId: string): Promise<CommandResults["comment.remove"]>;
  saveBrief(discussionId: string, brief: Brief): Promise<CommandResults["brief.save"]>;
  briefs: BriefBridge;
  ideas: IdeasBridge;
  designs: DesignsBridge;
  review: ReviewBridge;
  commits: CommitsBridge;
  memory: MemoryBridge;
  implementations: ImplementationBridge;
  saveAttachment(name: string, bytes: Uint8Array): Promise<Attachment>;
  /** `reveal` selects it in Finder, and never opens it. */
  sessionFile(file: SessionFile, action: FileAction["action"]): Promise<CommandResults["session.file"]>;
  /** The stored copy as a picture. Any other file gives no content. */
  loadAttachment(id: string, name: string): Promise<FileContent>;
  previewAttachment(id: string, name: string): Promise<AttachmentPreview>;
  completion: CompletionBridge;
  features: FeatureBridge;
  updates: UpdatesBridge;
  editors: EditorsBridge;
  copyText(text: string): Promise<null>;
  /** Hands a web or mail address to the system. Only for an address the user has seen and chosen. */
  openLink(address: string): Promise<CommandResults["link.open"]>;
  exportImage(fileName: string, data: string): Promise<CommandResults["image.export"]>;
  exportBrief(fileName: string, text: string): Promise<CommandResults["brief.export"]>;
  /** After a complete screen was drawn. Only a workspace means that a person can work. */
  reportReady(shows: WindowContent): Promise<null>;
  onWorkspaceEvent(listener: (event: WorkspaceEvent) => void): () => void;
  onCoreStopped(listener: () => void): () => void;
  /** From the menu of the app. */
  onOpenSettings(listener: () => void): () => void;
}

export const channels = {
  notifications: "octave:notifications",
  notificationClicked: "octave:notification-clicked",
  pageEscape: "octave:page-escape",
  pageExpand: "octave:page-expand",
  command: "octave:command",
  workspaceEvent: "octave:workspace-event",
  coreStopped: "octave:core-stopped",
  updateChanged: "octave:update-changed",
  openSettings: "octave:open-settings",
} as const;

export const maxAttachmentBytes = 25 * 1024 * 1024;
export const maxTitleLength = 120;
const maxListLength = 1000;
const maxIdLength = 200;
const maxAddressLength = 8000;

export class InvalidCommandError extends Error {
  override name = "InvalidCommandError";
}

/** The full address of a page or a mailbox. The system could start a program for anything else, so files, scripts and unknown kinds have none. */
export function webAddress(address: string) {
  const url = URL.parse(address);
  return url && ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : undefined;
}

/** SQLite returns text only up to the first NUL character, so nothing after it would survive. */
export function storableText(text: string) {
  return text.replaceAll("\0", "");
}

function parseId(value: unknown, name: string) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxIdLength || value.includes("\0")) throw new InvalidCommandError(`Invalid ${name}`);
  return value;
}

function parseSelection(value: unknown): AgentSelection {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 3) throw new InvalidCommandError("Invalid selection");
  const { backendId, modelId, thinkingId } = value as Record<string, unknown>;
  return {
    backendId: parseId(backendId, "backendId"),
    modelId: modelId === null ? null : parseId(modelId, "modelId"),
    thinkingId: thinkingId === null ? null : parseId(thinkingId, "thinkingId"),
  };
}

const parseAgent = (value: unknown) => (value === null ? null : parseSelection(value));

function parseOverride(value: unknown): ProjectAgentOverride {
  return value === null ? null : { selection: parseAgent(object(value, "selection")["selection"]) };
}

function parseIds(value: unknown, name: string) {
  if (!Array.isArray(value) || value.length > maxListLength) throw new InvalidCommandError(`Invalid ${name}`);
  return [...new Set(value.map((item) => parseId(item, name)))];
}

function parseText(value: unknown, name: string) {
  if (typeof value !== "string" || value.length > maxMessageLength) throw new InvalidCommandError(`Invalid ${name}`);
  return storableText(value);
}

/** Names and titles are one line. */
function parseTitle(value: unknown, name: string) {
  const title = parseText(value, name).replace(/\s+/g, " ").trim();
  if (title === "" || title.length > maxTitleLength) throw new InvalidCommandError(`Invalid ${name}`);
  return title;
}

function object(value: unknown, ...names: string[]) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new InvalidCommandError("Expected an object");
  if (Object.keys(value).some((key) => !names.includes(key))) throw new InvalidCommandError("Unexpected field");
  return value as Record<string, unknown>;
}

function parseDecision(value: unknown): DecisionRecord {
  const input = object(value, "id", "discussionId", "sourceEntryId", "text", "rationale", "status");
  const { status } = input;
  const text = parseText(input["text"], "text").trim();
  if (text === "" || (status !== "active" && status !== "withdrawn")) throw new InvalidCommandError("Invalid decision");
  return {
    id: parseId(input["id"], "id"),
    discussionId: parseId(input["discussionId"], "discussionId"),
    sourceEntryId: input["sourceEntryId"] === null ? null : parseId(input["sourceEntryId"], "sourceEntryId"),
    text,
    rationale: parseText(input["rationale"], "rationale").trim(),
    status,
  };
}

function parseCount(value: unknown, name: string, least: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < least) throw new InvalidCommandError(`Invalid ${name}`);
  return value;
}

function parseComment(value: unknown): PassageComment {
  const input = object(value, "id", "discussionId", "entryId", "start", "end", "quote", "place", "places", "text", "isQuestion");
  const start = parseCount(input["start"], "start", 0);
  const end = parseCount(input["end"], "end", start + 1);
  const quote = parseText(input["quote"], "quote");
  const place = parseCount(input["place"], "place", 1);
  const text = parseText(input["text"], "text").trim();
  if (quote.trim() === "" || quote.length !== end - start || text === "") throw new InvalidCommandError("Invalid comment");
  const isQuestion = input["isQuestion"];
  if (isQuestion !== undefined && (isQuestion !== true || input["entryId"] !== null)) throw new InvalidCommandError("Invalid question");
  return { id: parseId(input["id"], "id"), discussionId: parseId(input["discussionId"], "discussionId"), entryId: input["entryId"] === null ? null : parseId(input["entryId"], "entryId"), start, end, quote, place, places: parseCount(input["places"], "places", place), text, ...(isQuestion && { isQuestion }) };
}

function parseSubmittedDraft(value: unknown): SubmittedDraft {
  const input = object(value, "text", "returned", "commentIds", "commit");
  return {
    text: parseText(input["text"], "text"),
    ...(input["returned"] !== undefined && { returned: parseText(input["returned"], "returned") }),
    commentIds: parseIds(input["commentIds"], "commentIds"),
    ...(input["commit"] !== undefined && { commit: parseTweakCommit(input["commit"], { object, id: parseId, refuse }) }),
  };
}

function refuse(reason: string): never {
  throw new InvalidCommandError(reason);
}

/** Rejects unknown commands, unknown fields and values of the wrong shape. */
export function parseCommand(value: unknown): Command {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new InvalidCommandError("Expected an object");
  const input = value as Record<string, unknown>;

  const fields = (...names: string[]) => {
    const unknown = Object.keys(input).find((key) => key !== "type" && !names.includes(key));
    if (unknown !== undefined) throw new InvalidCommandError("Unexpected field");
  };
  const id = (name: string) => parseId(input[name], name);
  const text = () => parseText(input["text"], "text");
  const project = () => {
    const color = input["color"];
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) throw new InvalidCommandError("Invalid color");
    return { projectId: id("projectId"), name: parseTitle(input["name"], "name"), color, agentOverride: parseOverride(input["agentOverride"]) };
  };

  const reader = (): CommandReader => ({ fields, id: parseId, text: parseText, object, count: parseCount, refuse });

  switch (input["type"]) {
    case "window.ready": {
      fields("shows");
      const { shows } = input;
      if (shows !== "workspace" && shows !== "error") throw new InvalidCommandError("Invalid window content");
      return { type: "window.ready", shows };
    }
    case "storage.inspect":
    case "storage.cleanup":
    case "usage.history":
    case "instance.summary":
    case "update.look":
    case "update.start":
    case "update.open-log":
      fields();
      return { type: input["type"] };
    case "workspace.get": {
      fields("view");
      if (input["view"] === undefined) return { type: "workspace.get" };
      const view = object(input["view"], "view", "opened", "ideas", "drafts", "since");
      return { type: "workspace.get", view: { opened: parseIds(view["opened"], "opened"), ideas: parseIds(view["ideas"], "ideas"), drafts: parseIds(view["drafts"], "drafts"), ...(view["since"] !== undefined && { since: parseCount(view["since"], "since", 0) }) } };
    }
    case "discussion.get":
      fields("discussionId");
      return { type: "discussion.get", discussionId: id("discussionId") };
    case "discussion.unused":
    case "ideas.get":
      fields("projectId");
      return { type: input["type"], projectId: id("projectId") };
    case "runner.prefer": {
      fields("projectId", "mode", "runner");
      const mode = input["mode"];
      if (mode !== "discussion" && mode !== "implementation") throw new InvalidCommandError("Invalid mode");
      return { type: "runner.prefer", mode, projectId: input["projectId"] === null ? null : id("projectId"), runner: id("runner") };
    }
    case "runner.add": {
      fields("name", "host");
      const host = parseTitle(input["host"], "host");
      if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/.test(host)) throw new InvalidCommandError("Invalid SSH host");
      return { type: "runner.add", name: parseTitle(input["name"], "name"), host };
    }
    case "runner.enable":
      fields("id", "enabled");
      if (typeof input["enabled"] !== "boolean") throw new InvalidCommandError("Invalid enabled flag");
      return { type: "runner.enable", id: id("id"), enabled: input["enabled"] };
    case "runner.setup": {
      fields("id", "agent", "session", "action", "input", "packages");
      const { agent, action, input: data, packages } = input;
      if (agent === "system" && action === "install") {
        if (data !== undefined || !Array.isArray(packages) || !packages.length || new Set(packages).size !== packages.length ||
          ![machinePackages, claudePackages, Object.values(buildPackages).flat()].some((group: readonly string[]) => packages.every(pkg => group.includes(pkg)))) {
          throw new InvalidCommandError("Invalid system packages");
        }
        return { type: "runner.setup", id: id("id"), session: id("session"), agent, action, packages };
      }
      if (agent !== "system" && agent !== "codex" && agent !== "claude") throw new InvalidCommandError("Invalid agent");
      if (packages !== undefined || (agent === "system" && action !== "read" && action !== "input" && action !== "close")) {
        throw new InvalidCommandError("Invalid machine setup step");
      }
      if (action !== "check" && action !== "install" && action !== "login" && action !== "read" && action !== "input" && action !== "close") throw new InvalidCommandError("Invalid setup step");
      if (action === "input" ? typeof data !== "string" || data.length > 8192 : data !== undefined) throw new InvalidCommandError("Invalid terminal input");
      return { type: "runner.setup", id: id("id"), session: id("session"), agent, action, ...(typeof data === "string" && { input: data }) };
    }
    case "runner.check":
    case "runner.storage":
      fields("id");
      return { type: input["type"], id: id("id") };
    case "runner.save-storage": {
      fields("id", "folder");
      const { folder } = input;
      if (typeof folder !== "string" || !isRunnerFolder(folder)) throw new InvalidCommandError("Invalid runner folder");
      return { type: "runner.save-storage", id: id("id"), folder };
    }
    case "catalog.refresh":
      fields("force");
      if (input["force"] !== undefined && input["force"] !== true) throw new InvalidCommandError("Invalid check");
      return { type: "catalog.refresh", ...(input["force"] === true && { force: true }) };
    case "octies.get":
      fields();
      return { type: "octies.get" };
    case "octies.budget": {
      fields("budget");
      const b = input["budget"] as OctieBudget;
      if (!b || !Number.isSafeInteger(b.tokens) || b.tokens <= 0 ||
          !Number.isSafeInteger(b.concurrency) || b.concurrency <= 0 ||
          !Number.isInteger(b.day) || b.day < 0 || b.day > 6 ||
          typeof b.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time) ||
          typeof b.zone !== "string" || (b.zone !== "local" && b.zone !== "UTC" && !Intl.supportedValuesOf("timeZone").includes(b.zone)))
        throw new InvalidCommandError("Invalid budget");
      const { tokens, concurrency, day, time, zone } = b;
      return { type: "octies.budget", budget: { tokens, concurrency, day, time, zone } };
    }
    case "octies.global":
    case "octies.assign":
    case "octies.save": {
      const saving = input["type"] === "octies.save";
      const global = input["type"] === "octies.global";
      const config = input["config"] as GlobalOctie;
      if (global) fields("config");
      else if (saving) fields("template");
      else fields("projectId", "templateId", "overrides");
      const data = global ? config?.overrides as Record<string, unknown> : input[saving ? "template" : "overrides"] as Record<string, unknown>;
      if (!data || typeof data !== "object") throw new InvalidCommandError("Invalid Octie");
      const schedule = data["schedule"] as Schedule;
      const overrides: Overrides = {};
      if (saving || schedule !== undefined) {
        if (!validSchedule(schedule)) throw new InvalidCommandError("Invalid schedule");
        const { days, start, end, interval } = schedule;
        overrides.schedule = { days, start, end, interval };
      }
      if (saving || data["model"] !== undefined) overrides.model = parseSelection(data["model"]);
      if (saving || data["instructions"] !== undefined) {
        overrides.instructions = parseText(data["instructions"], "instructions");
        if (!overrides.instructions.trim()) throw new InvalidCommandError("Missing instructions");
      }
      if (!saving) {
        const { paused, cap } = data;
        if (data["reflection"] !== undefined) {
          if (typeof data["reflection"] !== "boolean") throw new InvalidCommandError("Invalid reflection setting");
          overrides.reflection = data["reflection"];
        }
        for (const key of ["inputLimit", "outputLimit"] as const) {
          const value = data[key];
          if (value === undefined) continue;
          if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new InvalidCommandError("Invalid reflection limit");
          overrides[key] = value;
        }
        if (paused !== undefined) {
          if (typeof paused !== "boolean") throw new InvalidCommandError("Invalid pause");
          overrides.paused = paused;
        }
        if (cap !== undefined) {
          if (typeof cap !== "number" || !Number.isSafeInteger(cap) || cap <= 0) throw new InvalidCommandError("Invalid run cap");
          overrides.cap = cap;
        }
      }
      if (global) {
        const projects = parseIds(config.projects, "projects");
        if (!projects.length || new Set(projects).size !== projects.length || typeof config.combined !== "boolean")
          throw new InvalidCommandError("Invalid global configuration");
        return { type: "octies.global", config: { templateId: parseId(config.templateId, "templateId"),
          runner: parseId(config.runner, "runner"), combined: config.combined, projects, overrides } };
      }
      if (!saving) return { type: "octies.assign", projectId: id("projectId"), templateId: id("templateId"), overrides };
      const name = parseTitle(data["name"], "name");
      if (!name.trim()) throw new InvalidCommandError("Missing name");
      return { type: "octies.save", template: {
        id: parseId(data["id"], "id"), name, role: parseText(data["role"], "role"),
        read: parseText(data["read"], "read"), result: parseText(data["result"], "result"),
        model: overrides.model!, schedule: overrides.schedule!, instructions: overrides.instructions!,
      } };
    }
    case "octie.ask":
      fields("text", "selection");
      return { type: "octie.ask", text: text(), selection: parseSelection(input["selection"]) };
    case "draft.get":
      fields("discussionId");
      return { type: "draft.get", discussionId: id("discussionId") };
    case "draft.save":
      fields("discussionId", "text");
      return { type: "draft.save", discussionId: id("discussionId"), text: text() };
    case "message.submit": {
      fields("discussionId", "submissionId", "text", "selection", "draft");
      const message = text();
      if (message.trim() === "") throw new InvalidCommandError("Empty message");
      return { type: "message.submit", discussionId: id("discussionId"), submissionId: id("submissionId"), text: message, selection: parseSelection(input["selection"]), ...(input["draft"] !== undefined && { draft: parseSubmittedDraft(input["draft"]) }) };
    }
    case "message.steer": {
      fields("discussionId", "runId", "submissionId", "text", "draft");
      const message = text();
      if (message.trim() === "") throw new InvalidCommandError("Empty message");
      return { type: "message.steer", discussionId: id("discussionId"), runId: id("runId"), submissionId: id("submissionId"), text: message, draft: parseSubmittedDraft(input["draft"]) };
    }
    case "steer.resolve": {
      fields("steerId", "choice");
      const choice = input["choice"];
      if (choice !== "edit" && choice !== "discard") throw new InvalidCommandError("Invalid choice");
      return { type: "steer.resolve", steerId: id("steerId"), choice };
    }
    case "steer.resend":
      fields("steerId", "selection");
      return { type: "steer.resend", steerId: id("steerId"), selection: parseAgent(input["selection"]) };
    case "activity.detail":
      fields("runId", "actionId");
      return { type: "activity.detail", runId: id("runId"), actionId: id("actionId") };
    case "activity.list":
    case "run.cancel":
    case "usage.get":
      fields("runId");
      return { type: input["type"], runId: id("runId") };
    case "inventory.get":
      fields("discussionId", "backendId");
      return { type: "inventory.get", discussionId: id("discussionId"), backendId: id("backendId") };
    case "request.answer": {
      fields("runId", "requestId", "decision");
      const decision = input["decision"];
      if (decision !== "allow" && decision !== "allow-session" && decision !== "deny") throw new InvalidCommandError("Invalid decision");
      return { type: "request.answer", runId: id("runId"), requestId: id("requestId"), decision };
    }
    case "sidebar.order":
      fields("projectId", "discussionIds");
      return { type: "sidebar.order", projectId: id("projectId"), discussionIds: parseIds(input["discussionIds"], "discussionIds") };
    case "projects.order":
      fields("projectIds");
      return { type: "projects.order", projectIds: parseIds(input["projectIds"], "projectIds") };
    case "sidebar.resize":
    case "commit-details.resize": {
      fields("width");
      const { type, width } = input;
      const { min, max } = type === "sidebar.resize" ? sidebarWidths : commitDetailsWidths;
      if (typeof width !== "number" || !Number.isInteger(width) || width < min || width > max) throw new InvalidCommandError("Invalid width");
      return { type, width };
    }
    case "file-pane.resize": {
      fields("part", "width");
      const { part, width } = input;
      if (part !== "pane" && part !== "tree") throw new InvalidCommandError("Invalid part");
      const { min, max } = filePaneWidths[part];
      if (typeof width !== "number" || !Number.isInteger(width) || width < min || width > max) throw new InvalidCommandError("Invalid width");
      return { type: "file-pane.resize", part, width };
    }
    case "experiment-pane.resize": {
      fields("width");
      const { width } = input;
      const { min, max } = experimentPaneWidths;
      if (width !== null && (typeof width !== "number" || !Number.isInteger(width) || width < min || width > max)) throw new InvalidCommandError("Invalid width");
      return { type: "experiment-pane.resize", width };
    }
    case "history.get": {
      fields("discussionId", "before");
      const before = input["before"];
      if (before !== null && !Number.isSafeInteger(before)) throw new InvalidCommandError("Invalid position");
      return { type: "history.get", discussionId: id("discussionId"), before: before as number | null };
    }
    case "history.firstPrompt":
      fields("discussionId");
      return { type: "history.firstPrompt", discussionId: id("discussionId") };
    case "history.topics":
      fields("discussionIds");
      return { type: "history.topics", discussionIds: parseIds(input["discussionIds"], "discussionIds") };
    case "history.scope":
      fields("implementationId");
      return { type: "history.scope", implementationId: id("implementationId") };
    case "history.search": {
      fields("projectId", "query");
      const query = parseText(input["query"], "query");
      if (query.length > maxHistoryQuery) throw new InvalidCommandError("Invalid query");
      return { type: "history.search", projectId: id("projectId"), query };
    }
    case "project.create":
      fields("projectId", "discussionId", "name", "color", "agentOverride");
      return { type: "project.create", discussionId: id("discussionId"), ...project() };
    case "project.permissions":
      fields("projectId", "auto", "runId");
      if (typeof input["auto"] !== "boolean") throw new InvalidCommandError("Invalid permission mode");
      return { type: "project.permissions", projectId: id("projectId"), auto: input["auto"], ...(input["runId"] !== undefined && { runId: id("runId") }) };
    case "project.update":
      fields("projectId", "name", "color", "agentOverride", "cleanup", "setupCommand");
      return { type: "project.update", ...project(), ...(input["setupCommand"] !== undefined && { setupCommand: parseSetup(input["setupCommand"], reader()) ?? "" }), ...(input["cleanup"] !== undefined && { cleanup: parseCleanupOverride(input["cleanup"], reader()) }) };
    case "discussion.create":
      fields("discussionId", "projectId", "title", "mainId", "question", "runner");
      return { type: "discussion.create", ...("runner" in input && { runner: id("runner") }), ...("mainId" in input && { focus: { mainId: id("mainId"), question: parseText(input["question"], "question") } }), discussionId: id("discussionId"), projectId: id("projectId"), ...("title" in input && { title: parseTitle(input["title"], "title") }) };
    case "discussion.rename":
      fields("discussionId", "title");
      return { type: "discussion.rename", discussionId: id("discussionId"), title: parseTitle(input["title"], "title") };
    case "discussion.note": {
      fields("discussionId", "note");
      const note = parseText(input["note"], "note").trim();
      if (note.length > maxNoteLength) throw new InvalidCommandError("Invalid note");
      return { type: "discussion.note", discussionId: id("discussionId"), note };
    }
    case "discussion.close":
      fields("discussionId", "childIds");
      return { type: "discussion.close", discussionId: id("discussionId"), ...("childIds" in input && { childIds: parseIds(input["childIds"], "childIds") }) };
    case "octies.read":
    case "octies.continue":
    case "discussion.reopen":
      fields("discussionId");
      return { type: input["type"], discussionId: id("discussionId") };
    case "discussion.link":
      fields("discussionId", "projectIds", "researchProjectIds");
      return { type: "discussion.link", discussionId: id("discussionId"), projectIds: parseIds(input["projectIds"], "projectIds"), ...("researchProjectIds" in input && { researchProjectIds: parseIds(input["researchProjectIds"], "researchProjectIds") }) };
    case "discussion.choose-agent":
      fields("discussionId", "agent");
      return { type: "discussion.choose-agent", discussionId: id("discussionId"), agent: parseAgent(input["agent"]) };
    case "default-agent.save":
      fields("agent");
      return { type: "default-agent.save", agent: parseAgent(input["agent"]) };
    case "agent.set-enabled":
      fields("backendId", "isEnabled");
      if (typeof input["isEnabled"] !== "boolean") throw new InvalidCommandError("Invalid agent setting");
      return { type: "agent.set-enabled", backendId: id("backendId"), isEnabled: input["isEnabled"] };
    case "model.pin": {
      fields("model", "isPinned");
      const model = object(input["model"], "backendId", "modelId");
      if (typeof input["isPinned"] !== "boolean") throw new InvalidCommandError("Invalid pin");
      return { type: "model.pin", model: { backendId: parseId(model["backendId"], "backendId"), modelId: parseId(model["modelId"], "modelId") }, isPinned: input["isPinned"] };
    }
    case "decision.save":
      fields("decision");
      return { type: "decision.save", decision: parseDecision(input["decision"]) };
    case "comment.save":
      fields("comment");
      return { type: "comment.save", comment: parseComment(input["comment"]) };
    case "comment.remove":
      fields("discussionId", "commentId");
      return { type: "comment.remove", discussionId: id("discussionId"), commentId: id("commentId") };
    case "attachment.save": {
      fields("name", "bytes");
      const { name, bytes } = input;
      if (!validAttachmentName(name)) throw new InvalidCommandError("Invalid attachment name");
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxAttachmentBytes) throw new InvalidCommandError("Invalid attachment data");
      return { type: "attachment.save", name, bytes };
    }
    case "session.file": {
      fields("file", "action");
      const { action, file } = input;
      if (action !== "download" && action !== "cancel" && action !== "video" && action !== "reveal") throw new InvalidCommandError("Invalid action");
      if (!file || typeof file !== "object" || !("type" in file) || (file.type !== "attachment.load" && file.type !== "review.preview")) throw new InvalidCommandError("Invalid source");
      const source = parseCommand(file);
      if (source.type !== "attachment.load" && source.type !== "review.preview") throw new InvalidCommandError("Invalid source");
      return { type: "session.file", action, file: source };
    }
    case "attachment.load":
    case "attachment.preview": {
      fields("attachmentId", "name");
      const { attachmentId: stored, name } = input;
      if (typeof stored !== "string" || !attachmentId.test(stored)) throw new InvalidCommandError("Invalid attachment id");
      if (!validAttachmentName(name)) throw new InvalidCommandError("Invalid attachment name");
      return { type: input["type"], attachmentId: stored, name };
    }
    case "text.copy":
      fields("text");
      return { type: "text.copy", text: text() };
    case "link.open": {
      fields("address");
      const address = typeof input["address"] === "string" && input["address"].length <= maxAddressLength ? webAddress(input["address"]) : undefined;
      if (address === undefined) throw new InvalidCommandError("Invalid address");
      return { type: "link.open", address };
    }
    case "image.export": {
      fields("fileName", "data");
      const fileName = input["fileName"];
      const data = input["data"];
      if (typeof fileName !== "string" || !fileName || fileName.length > 4096 || fileName.includes("/")) throw new InvalidCommandError("Invalid image name");
      if (typeof data !== "string" || !data || data.length > Math.ceil(maxImageBytes / 3) * 4 || data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(data)) throw new InvalidCommandError("Invalid image data");
      return { type: "image.export", fileName, data };
    }
    case "brief.export": {
      fields("fileName", "text");
      const fileName = input["fileName"];
      // Only a suggestion for the save dialog, but it must not carry a folder.
      if (typeof fileName !== "string" || !/^[\p{L}\p{N}-]{1,80}\.md$/u.test(fileName)) throw new InvalidCommandError("Invalid file name");
      return { type: "brief.export", fileName, text: parseMarkdown(input["text"], { refuse }) };
    }
    case "design.export": {
      fields("fileName", "html");
      const fileName = input["fileName"];
      const html = parseMarkup(input["html"], maxExportLength);
      if (typeof fileName !== "string" || !/^[\p{L}\p{N}-]{1,80}\.html$/u.test(fileName)) throw new InvalidCommandError("Invalid file name");
      if (html === undefined) throw new InvalidCommandError("Invalid html");
      return { type: "design.export", fileName, html };
    }
    case "design.picture":
      fields("wanted");
      return { type: "design.picture", wanted: parseWantedPicture(input["wanted"], reader()) };
    default: {
      const read = reader();
      return parseBriefCommand(input, read, parseSelection) ?? parsePromptCommand(input, read) ?? parseIdeasCommand(input, read) ?? parseDesignsCommand(input, read) ?? parseReviewCommand(input, read) ?? parseCommitsCommand(input, read) ?? parseMemoryCommand(input, read, parseAgent) ?? parseImplementationCommand(input, read, parseSelection) ?? parseCompletionCommand(input, read) ?? parseFeatureCommand(input, read) ?? parseCleanupCommand(input, read) ?? parseEditorCommand(input, read) ?? refuse("Unknown command");
    }
  }
}
export * from "./design-flows.ts";
export * from "./plan.ts";
export * from "./feature.ts";
