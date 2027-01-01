import type { AgentDefault } from "./agents.ts";
import type { CommandReader } from "./ideas.ts";

/** Where a piece of knowledge holds. A shared one never says which other projects have it. */
export type KnowledgeScope = { kind: "discussion" } | { kind: "project"; projectId: string } | { kind: "shared" } | { kind: "personal" };

export interface KnowledgeRef {
  id: string;
  revision: number;
}

/** What a window may see of it. References to its source and to other projects stay in the core. */
export interface KnowledgeItem extends KnowledgeRef {
  scope: KnowledgeScope;
  topic: string;
  kind: "decision" | "preference" | "problem" | "proposal" | "observation";
  state: "active" | "tentative" | "deferred" | "abandoned" | "superseded" | "resolved" | "withdrawn";
  text: string;
  /** The words it came from can be shown here. */
  hasSource: boolean;
  /** Octave made it from approvals and Git. It can be left out of a discussion, and nothing else. */
  isEvidence?: true;
  /** When a problem was first said, in milliseconds. */
  reportedAt?: number;
}

/**
 * - `new`: goes out with this message.
 * - `changed`: goes out again, because the agent has an older version.
 * - `known`: the agent has it from an earlier message of this session.
 * - `handoff`: a decision of this discussion says the same, and a new session gets that one.
 * - `ended`: the agent is told that it no longer holds.
 */
export type KnowledgeUse = "new" | "changed" | "known" | "handoff" | "ended";

export interface UsedKnowledge {
  item: KnowledgeItem;
  use: KnowledgeUse;
  /** Something narrower about the same topic goes along, and holds here instead where the two disagree. */
  hasException: boolean;
}

/** Why it goes along: a rule for all work, said in this discussion or where it was planned, about a topic that the message names, or anything else. */
export type KnowledgePart = "rule" | "discussion" | "topic" | "other";

export interface PlannedKnowledge extends UsedKnowledge {
  part: KnowledgePart;
  /** The name of the topic that brought it. */
  topic?: string;
  /** The words of the message that it matches, when only the best of a big topic go along. */
  matches?: string[];
}

export interface NamedKnowledge {
  name: string;
  /** Everything about it that could go along. */
  total: number;
  /** The message only goes on with it. An earlier one has the name. */
  isEarlier: boolean;
  /** The session has these titles already. */
  isListed: boolean;
  /** What goes along only as a title, by the discussion that it comes from. `null` when that one must not be named here. */
  more: { title: string | null; items: KnowledgeItem[] }[];
}

/** What the next message would bring along, from the same code that sends it. */
export interface KnowledgePreview {
  /** Pass it on with a change. */
  version: string;
  /** `renewed`: the agent had read something that was taken back since, so the next message starts it over without that. */
  session: "new" | "continued" | "renewed";
  used: PlannedKnowledge[];
  /** The topics whose whole name is in the message, or in the one that a short follow-up belongs to. */
  topics: NamedKnowledge[];
  /** What the person asked for in full. It goes along once. */
  requestedIds: string[];
  /** `state`: its own state keeps it out. `no-room`: other knowledge came first. */
  related: { item: KnowledgeItem; reason: "state" | "no-room" }[];
  excluded: KnowledgeItem[];
  /** Exactly what is added in front of the message. Empty when nothing is. */
  context: string;
  /** Everything that stands in front of the message, with `context` in it: also decisions and messages for a new session. */
  before: string;
  /** What Octave adds below the message, so that the agent can report about it. Empty when it cannot. */
  after: string;
  limit: number;
}

export type KnowledgeEdit = { action: "correct"; text: string } | { action: "exclude" | "include" | "withdraw" | "undo" };

/** Where the person can put a record. It stays there, whatever becomes of the work. */
export type KnowledgePlace = "rule" | "work" | "past";

export interface ProjectRecord extends KnowledgeRef {
  /** `dropped`: its work was given up, so agents do not get it. `replaced`: something newer holds instead. */
  group: KnowledgePlace | "dropped" | "replaced";
  topic: string;
  text: string;
  isProblem: boolean;
  /** The discussion that it comes from. `null` when it was written here, or in a project that must not be named. */
  from: string | null;
  /** When it was first said, in milliseconds. */
  at: number | null;
  /** Octave took it for a rule by itself. */
  isAutomatic: boolean;
  isMoved: boolean;
  isEverywhere: boolean;
  hasSource: boolean;
  /** The words that hold instead. */
  replacement: string | null;
}

/** The records of one topic, or the rules, with a list of everything else to choose from. A search leaves out what does not match. */
export interface ProjectKnowledge {
  ruleCount: number;
  topics: { name: string; count: number; /** Some of it is about work that goes on. */ isCurrent: boolean }[];
  /** What `records` are about: the wanted topic, or the first one that has a match. `null` for the rules. */
  topic: string | null;
  records: ProjectRecord[];
}

/** Only an undo moves something to `null`, which gives it back to the sorting. */
export type ProjectKnowledgeEdit = { action: "correct"; text: string } | { action: "withdraw" | "undo" } | { action: "move"; to: KnowledgePlace | null };

/** Takes a change back. */
export interface ProjectKnowledgeUndo {
  ref: KnowledgeRef;
  edit: ProjectKnowledgeEdit;
}

export type ProjectKnowledgeResult = { status: "accepted"; undo: ProjectKnowledgeUndo | null } | { status: "rejected"; reason: "stale" | "denied" };

/** What a message brought along. A run from before Octave had project knowledge has no record. */
export type PastKnowledge =
  | { status: "loaded"; used: (UsedKnowledge & { /** Shows the text of now, which is not what the agent got. */ isChangedSince: boolean })[]; /** Taken back since, so only their number is left. */ goneCount: number; characters: number }
  | { status: "rejected"; reason: "not-recorded" | "unknown-run" };

/** One entry as it reads now, which can be other words than were sent or saved. */
export interface ReplyKnowledgeItem extends Pick<KnowledgeItem, "id" | "topic" | "text"> {
  since: "unchanged" | "changed" | "replaced";
}

/** What Octave has on record around a reply. It says nothing about what the agent made of it. */
export interface ReplyKnowledge {
  runId: string;
  /** Went out with its message, and the agent is known to have read that. What the agent had from before is not here. */
  sent: ReplyKnowledgeItem[];
  /** Captured from the messages that the reply answers, also when a later reply reported it. */
  saved: ReplyKnowledgeItem[];
}

/** For the whole profile. What is known already stays, and goes along with messages, whatever these say. */
export interface MemorySettings {
  /** Agents may report what the person settles. Otherwise nothing is read out of new messages, also not later. */
  isCapturing: boolean;
  /** The most tokens that requests in the background may use in any 24 hours. 0 allows none. They also need `isCapturing`. */
  backgroundTokens: number;
}

/** Reporting is part of a reply. Requests of their own begin only once the person gives them an allowance. */
export const defaultMemorySettings: Readonly<MemorySettings> = { isCapturing: true, backgroundTokens: 0 };

/** Less is not enough for one request. */
export const backgroundTokenLimits = { least: 20_000, most: 5_000_000 } as const;

/** Why messages that wait are not looked at. `limit-reached` is about the subscription, and `no-budget` about the allowance. */
export type BackgroundSkip = "no-budget" | "limit-reached" | "unsupported-backend" | "backend-unavailable" | "nothing-usable";

export interface BackgroundRequest {
  id: string;
  discussionId: string;
  /** In milliseconds. */
  startedAt: number;
  status: "running" | "completed" | "cancelled" | "failed" | "uncertain";
  /** `null` when the agent never said it. */
  tokens: number | null;
  /** What it takes from the allowance: its whole limit when nobody knows what it used. */
  countedTokens: number;
  savedCount: number;
}

/** The last 24 hours, in counts. */
export interface MemoryUsage {
  background: { countedTokens: number; requests: number };
  /** The latest requests, newest first, also from before. */
  latest: BackgroundRequest[];
  /** Messages that no agent could report on. */
  waitingMessages: number;
  lastSkip: BackgroundSkip | null;
  /** Of agents at work. Their tokens are a part of the reply, and no agent reports them apart. */
  replies: { replies: number; reports: number; savedCount: number };
}

export type MemoryCommand =
  | { type: "memory.save-settings"; settings: MemorySettings }
  | { type: "memory.usage" }
  | { type: "memory.project"; projectId: string; topic: string | null; query: string }
  | { type: "memory.project-source"; projectId: string; ref: KnowledgeRef }
  | { type: "memory.project-edit"; projectId: string; ref: KnowledgeRef; edit: ProjectKnowledgeEdit }
  | { type: "memory.add-rule"; projectId: string; text: string }
  /** Asks for records in full with the next message, or takes that back. */
  | { type: "memory.request"; discussionId: string; ids: string[]; isWanted: boolean }
  /** Reads only. `text` is the message as it would be sent now. */
  | { type: "memory.preview"; discussionId: string; text: string; agent: AgentDefault }
  | { type: "memory.source"; discussionId: string; ref: KnowledgeRef }
  | { type: "memory.edit"; discussionId: string; version: string; ref: KnowledgeRef; edit: KnowledgeEdit }
  | { type: "memory.past"; discussionId: string; runId: string }
  | { type: "memory.replies"; discussionId: string };

export interface MemoryResults {
  "memory.save-settings": { status: "accepted" };
  "memory.usage": MemoryUsage;
  "memory.project": ProjectKnowledge;
  "memory.project-source": { status: "loaded"; excerpt: string } | { status: "rejected"; reason: "hidden" };
  "memory.project-edit": ProjectKnowledgeResult;
  "memory.add-rule": ProjectKnowledgeResult;
  "memory.request": { status: "accepted" } | { status: "rejected"; reason: "unknown-discussion" };
  "memory.preview":
    | { status: "loaded"; preview: KnowledgePreview }
    | { status: "rejected"; reason: "unknown-discussion" }
    | { status: "rejected"; reason: "decisions-too-long"; characters: number; limit: number };
  "memory.source":
    | { status: "loaded"; excerpt: string; /** The message that has these words, where this discussion may lead to it. */ place: { discussionId: string; entryId: string } | null }
    | { status: "rejected"; reason: "hidden" };
  /** `stale`: it changed in the meantime, so look at it again first. */
  "memory.edit": { status: "accepted" } | { status: "rejected"; reason: "stale" | "denied" };
  "memory.past": PastKnowledge;
  /** Only the replies that have something. What was withdrawn or excluded here is left out. */
  "memory.replies": ReplyKnowledge[];
}

export interface MemoryBridge {
  saveSettings(settings: MemorySettings): Promise<MemoryResults["memory.save-settings"]>;
  /** `topic`: `null` for the rules. */
  project(projectId: string, topic: string | null, query: string): Promise<ProjectKnowledge>;
  getProjectSource(projectId: string, ref: KnowledgeRef): Promise<MemoryResults["memory.project-source"]>;
  editProject(projectId: string, ref: KnowledgeRef, edit: ProjectKnowledgeEdit): Promise<ProjectKnowledgeResult>;
  addRule(projectId: string, text: string): Promise<ProjectKnowledgeResult>;
  request(discussionId: string, ids: string[], isWanted: boolean): Promise<MemoryResults["memory.request"]>;
  getUsage(): Promise<MemoryUsage>;
  preview(discussionId: string, text: string, agent: AgentDefault): Promise<MemoryResults["memory.preview"]>;
  getSource(discussionId: string, ref: KnowledgeRef): Promise<MemoryResults["memory.source"]>;
  edit(discussionId: string, version: string, ref: KnowledgeRef, edit: KnowledgeEdit): Promise<MemoryResults["memory.edit"]>;
  getPast(discussionId: string, runId: string): Promise<MemoryResults["memory.past"]>;
  getReplies(discussionId: string): Promise<ReplyKnowledge[]>;
}

/** Says nothing about what changed or where, because a window can show another project. */
export type MemoryChange = { type: "memory.changed" } | { type: "memory-settings.changed"; settings: MemorySettings };

/** Longer than any statement should be, and short enough to fit into a message together with others. */
export const maxKnowledgeLength = 1000;

/** Undefined when the command belongs to another part of Octave. */
export function parseMemoryCommand(input: Record<string, unknown>, read: CommandReader, parseAgent: (value: unknown) => AgentDefault): MemoryCommand | undefined {
  const discussionId = () => read.id(input["discussionId"], "discussionId");
  const projectId = () => read.id(input["projectId"], "projectId");
  const ref = () => {
    const { id, revision } = read.object(input["ref"], "id", "revision");
    return { id: read.id(id, "id"), revision: read.count(revision, "revision", 0) };
  };
  switch (input["type"]) {
    case "memory.save-settings": {
      read.fields("settings");
      const { isCapturing, backgroundTokens } = read.object(input["settings"], "isCapturing", "backgroundTokens");
      const tokens = read.count(backgroundTokens, "backgroundTokens", 0);
      if (typeof isCapturing !== "boolean" || (tokens !== 0 && tokens < backgroundTokenLimits.least) || tokens > backgroundTokenLimits.most) return read.refuse("Invalid settings");
      return { type: "memory.save-settings", settings: { isCapturing, backgroundTokens: tokens } };
    }
    case "memory.project":
      read.fields("projectId", "topic", "query");
      return { type: "memory.project", projectId: projectId(), topic: input["topic"] === null ? null : read.text(input["topic"], "topic"), query: read.text(input["query"], "query") };
    case "memory.project-source":
      read.fields("projectId", "ref");
      return { type: "memory.project-source", projectId: projectId(), ref: ref() };
    case "memory.project-edit":
      read.fields("projectId", "ref", "edit");
      return { type: "memory.project-edit", projectId: projectId(), ref: ref(), edit: parseProjectEdit(input["edit"], read) };
    case "memory.add-rule":
      read.fields("projectId", "text");
      return { type: "memory.add-rule", projectId: projectId(), text: parseStatement(input["text"], read) };
    case "memory.request": {
      read.fields("discussionId", "ids", "isWanted");
      const { ids, isWanted } = input;
      if (!Array.isArray(ids) || ids.length > maxRequested || typeof isWanted !== "boolean") return read.refuse("Invalid request");
      return { type: "memory.request", discussionId: discussionId(), ids: ids.map((id) => read.id(id, "id")), isWanted };
    }
    case "memory.usage":
      read.fields();
      return { type: "memory.usage" };
    case "memory.preview":
      read.fields("discussionId", "text", "agent");
      return { type: "memory.preview", discussionId: discussionId(), text: read.text(input["text"], "text"), agent: parseAgent(input["agent"]) };
    case "memory.source":
      read.fields("discussionId", "ref");
      return { type: "memory.source", discussionId: discussionId(), ref: ref() };
    case "memory.edit":
      read.fields("discussionId", "version", "ref", "edit");
      return { type: "memory.edit", discussionId: discussionId(), version: read.text(input["version"], "version"), ref: ref(), edit: parseEdit(input["edit"], read) };
    case "memory.past":
      read.fields("discussionId", "runId");
      return { type: "memory.past", discussionId: discussionId(), runId: read.id(input["runId"], "runId") };
    case "memory.replies":
      read.fields("discussionId");
      return { type: "memory.replies", discussionId: discussionId() };
    default:
      return undefined;
  }
}

/** More than anyone wants in one message. */
const maxRequested = 200;

function parseStatement(value: unknown, read: CommandReader) {
  const statement = read.text(value, "text").trim();
  return statement === "" || statement.length > maxKnowledgeLength ? read.refuse("Invalid text") : statement;
}

function parseProjectEdit(value: unknown, read: CommandReader): ProjectKnowledgeEdit {
  const { action, text, to } = read.object(value, "action", "text", "to");
  if (action === "correct" && to === undefined) return { action, text: parseStatement(text, read) };
  if (text !== undefined) return read.refuse("Invalid edit");
  if (action === "move" && (to === null || to === "rule" || to === "work" || to === "past")) return { action, to };
  if (to !== undefined || (action !== "withdraw" && action !== "undo")) return read.refuse("Invalid edit");
  return { action };
}

function parseEdit(value: unknown, read: CommandReader): KnowledgeEdit {
  const { action, text } = read.object(value, "action", "text");
  if (action === "correct") {
    return { action, text: parseStatement(text, read) };
  }
  if (text !== undefined || (action !== "exclude" && action !== "include" && action !== "withdraw" && action !== "undo")) return read.refuse("Invalid edit");
  return { action };
}
