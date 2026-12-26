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
  state: "active" | "tentative" | "deferred" | "abandoned" | "superseded" | "withdrawn";
  text: string;
  /** The words it came from can be shown here. */
  hasSource: boolean;
  /** Octave made it from approvals and Git. It can be left out of a discussion, and nothing else. */
  isEvidence?: true;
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

/** What the next message would bring along, from the same code that sends it. */
export interface KnowledgePreview {
  /** Pass it on with a change. */
  version: string;
  /** `renewed`: the agent had read something that was taken back since, so the next message starts it over without that. */
  session: "new" | "continued" | "renewed";
  used: UsedKnowledge[];
  /** `state`: its own state keeps it out. `unrelated`: it has nothing to do with this message. `no-room`: other knowledge came first. */
  related: { item: KnowledgeItem; reason: "state" | "unrelated" | "no-room" }[];
  excluded: KnowledgeItem[];
  /** Exactly what is added in front of the message. Empty when nothing is. */
  context: string;
  limit: number;
}

export type KnowledgeEdit = { action: "correct"; text: string } | { action: "exclude" | "include" | "withdraw" | "undo" };

/** What a message brought along. A run from before Octave had project knowledge has no record. */
export type PastKnowledge =
  | { status: "loaded"; used: (UsedKnowledge & { /** Shows the text of now, which is not what the agent got. */ isChangedSince: boolean })[]; /** Taken back since, so only their number is left. */ goneCount: number; characters: number }
  | { status: "rejected"; reason: "not-recorded" | "unknown-run" };

export type MemoryCommand =
  /** Reads only. `text` is the message as it would be sent now. */
  | { type: "memory.preview"; discussionId: string; text: string; agent: AgentDefault }
  | { type: "memory.source"; discussionId: string; ref: KnowledgeRef }
  | { type: "memory.edit"; discussionId: string; version: string; ref: KnowledgeRef; edit: KnowledgeEdit }
  | { type: "memory.past"; discussionId: string; runId: string };

export interface MemoryResults {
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
}

export interface MemoryBridge {
  preview(discussionId: string, text: string, agent: AgentDefault): Promise<MemoryResults["memory.preview"]>;
  getSource(discussionId: string, ref: KnowledgeRef): Promise<MemoryResults["memory.source"]>;
  edit(discussionId: string, version: string, ref: KnowledgeRef, edit: KnowledgeEdit): Promise<MemoryResults["memory.edit"]>;
  getPast(discussionId: string, runId: string): Promise<MemoryResults["memory.past"]>;
}

/** Says nothing about what changed or where, because a window can show another project. */
export type MemoryChange = { type: "memory.changed" };

/** Longer than any statement should be, and short enough to fit into a message together with others. */
export const maxKnowledgeLength = 1000;

/** Undefined when the command belongs to another part of Octave. */
export function parseMemoryCommand(input: Record<string, unknown>, read: CommandReader, parseAgent: (value: unknown) => AgentDefault): MemoryCommand | undefined {
  const discussionId = () => read.id(input["discussionId"], "discussionId");
  const ref = () => {
    const { id, revision } = read.object(input["ref"], "id", "revision");
    return { id: read.id(id, "id"), revision: read.count(revision, "revision", 0) };
  };
  switch (input["type"]) {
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
    default:
      return undefined;
  }
}

function parseEdit(value: unknown, read: CommandReader): KnowledgeEdit {
  const { action, text } = read.object(value, "action", "text");
  if (action === "correct") {
    const statement = read.text(text, "text").trim();
    if (statement === "" || statement.length > maxKnowledgeLength) read.refuse("Invalid text");
    return { action, text: statement };
  }
  if (text !== undefined || (action !== "exclude" && action !== "include" && action !== "withdraw" && action !== "undo")) return read.refuse("Invalid edit");
  return { action };
}
