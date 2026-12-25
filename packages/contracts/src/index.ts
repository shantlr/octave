export const scenarioNames = ["empty", "busy-workspace", "interrupted-agent"] as const;
export type ScenarioName = (typeof scenarioNames)[number];

export function isScenarioName(value: unknown): value is ScenarioName {
  return scenarioNames.includes(value as ScenarioName);
}

export interface Project {
  id: string;
  name: string;
  color: string;
}

export interface Discussion {
  id: string;
  title: string;
  homeProjectId: string;
  linkedProjectIds: string[];
}

export interface Entry {
  id: string;
  discussionId: string;
  runId: string;
  role: "user" | "agent";
  text: string;
}

export type RunStatus = "streaming" | "waiting" | "completed" | "interrupted";

export interface Run {
  id: string;
  discussionId: string;
  submissionId: string;
  status: RunStatus;
}

export type Decision = "allow" | "deny";
export type RequestStatus = "pending" | "allowed" | "denied" | "expired";

export interface PermissionRequest {
  id: string;
  runId: string;
  discussionId: string;
  title: string;
  detail: string;
  status: RequestStatus;
}

export const sidebarWidths = { min: 200, max: 420, initial: 246 } as const;

/** Everything a window needs. Events with a higher sequence continue from here. */
export interface WorkspaceSnapshot {
  sequence: number;
  projects: Project[];
  discussions: Discussion[];
  entries: Entry[];
  runs: Run[];
  requests: PermissionRequest[];
  drafts: Record<string, string>;
  sidebarWidth: number;
}

export type WorkspaceChange =
  | { type: "entry.added"; entry: Entry }
  | { type: "entry.appended"; entryId: string; discussionId: string; text: string }
  | { type: "run.changed"; run: Run }
  | { type: "request.changed"; request: PermissionRequest };

export type WorkspaceEvent = WorkspaceChange & { sequence: number };

/** Safe to display and log. Never add a path here. */
export interface InstanceSummary {
  profileId: string;
  profileKind: ProfileKind;
  branch: string;
  launchId: string;
  scenario: ScenarioName;
  electronVersion: string;
}

export const profileKinds = ["development", "test"] as const;
export type ProfileKind = (typeof profileKinds)[number];

export type SubmitResult =
  | { status: "accepted"; runId: string; duplicate: boolean }
  | { status: "rejected"; reason: "unknown-discussion" | "run-active" | "submission-conflict" };

export type AnswerResult =
  | { status: "accepted" }
  | { status: "rejected"; reason: "unknown-request" | "already-answered" | "expired" };

export type SaveDraftResult = { status: "saved" } | { status: "rejected"; reason: "unknown-discussion" };

export type CoreCommand =
  | { type: "workspace.get" }
  | { type: "draft.save"; discussionId: string; text: string }
  | { type: "message.submit"; discussionId: string; submissionId: string; text: string }
  | { type: "request.answer"; runId: string; requestId: string; decision: Decision }
  | { type: "sidebar.resize"; width: number };

export type Command = CoreCommand | { type: "instance.summary" } | { type: "window.ready" };

export interface CommandResults {
  "workspace.get": WorkspaceSnapshot;
  "draft.save": SaveDraftResult;
  "message.submit": SubmitResult;
  "request.answer": AnswerResult;
  "sidebar.resize": null;
  "instance.summary": InstanceSummary;
  "window.ready": null;
}

/** The only object the renderer receives from the preload script. */
export interface OctaveBridge {
  getInstance(): Promise<InstanceSummary>;
  getWorkspace(): Promise<WorkspaceSnapshot>;
  saveDraft(discussionId: string, text: string): Promise<SaveDraftResult>;
  submitMessage(discussionId: string, submissionId: string, text: string): Promise<SubmitResult>;
  answerRequest(runId: string, requestId: string, decision: Decision): Promise<AnswerResult>;
  saveSidebarWidth(width: number): Promise<null>;
  reportReady(): Promise<null>;
  onWorkspaceEvent(listener: (event: WorkspaceEvent) => void): () => void;
  onCoreStopped(listener: () => void): () => void;
}

export const channels = {
  command: "octave:command",
  workspaceEvent: "octave:workspace-event",
  coreStopped: "octave:core-stopped",
} as const;

export const maxMessageLength = 100_000;
const maxIdLength = 200;

export class InvalidCommandError extends Error {
  override name = "InvalidCommandError";
}

/** SQLite returns text only up to the first NUL character, so nothing after it would survive. */
export function storableText(text: string) {
  return text.replaceAll("\0", "");
}

/** Rejects unknown commands, unknown fields and values of the wrong shape. */
export function parseCommand(value: unknown): Command {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new InvalidCommandError("Expected an object");
  const input = value as Record<string, unknown>;

  const fields = (...names: string[]) => {
    const unknown = Object.keys(input).find((key) => key !== "type" && !names.includes(key));
    if (unknown !== undefined) throw new InvalidCommandError("Unexpected field");
  };
  const id = (name: string) => {
    const field = input[name];
    if (typeof field !== "string" || field.length === 0 || field.length > maxIdLength || field.includes("\0")) throw new InvalidCommandError(`Invalid ${name}`);
    return field;
  };
  const text = () => {
    const field = input["text"];
    if (typeof field !== "string" || field.length > maxMessageLength) throw new InvalidCommandError("Invalid text");
    return storableText(field);
  };

  switch (input["type"]) {
    case "workspace.get":
    case "instance.summary":
    case "window.ready":
      fields();
      return { type: input["type"] };
    case "draft.save":
      fields("discussionId", "text");
      return { type: "draft.save", discussionId: id("discussionId"), text: text() };
    case "message.submit": {
      fields("discussionId", "submissionId", "text");
      const message = text();
      if (message.trim() === "") throw new InvalidCommandError("Empty message");
      return { type: "message.submit", discussionId: id("discussionId"), submissionId: id("submissionId"), text: message };
    }
    case "request.answer": {
      fields("runId", "requestId", "decision");
      const decision = input["decision"];
      if (decision !== "allow" && decision !== "deny") throw new InvalidCommandError("Invalid decision");
      return { type: "request.answer", runId: id("runId"), requestId: id("requestId"), decision };
    }
    case "sidebar.resize": {
      fields("width");
      const width = input["width"];
      if (typeof width !== "number" || !Number.isInteger(width) || width < sidebarWidths.min || width > sidebarWidths.max) throw new InvalidCommandError("Invalid width");
      return { type: "sidebar.resize", width };
    }
    default:
      throw new InvalidCommandError("Unknown command");
  }
}
