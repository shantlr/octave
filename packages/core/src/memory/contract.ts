// Private boundary inside of the core.
// No renderer imports. Only trusted core code chooses the discussion and provider session.
export type MemoryScope =
  | { kind: "discussion"; discussionId: string }
  | { kind: "project"; projectId: string }
  | { kind: "shared"; projectIds: readonly string[] }
  | { kind: "personal" };

export type MemoryRef = { id: string; revision: number };

export interface MemoryItem extends MemoryRef {
  scope: MemoryScope;
  topic: string;
  kind: "decision" | "preference" | "problem" | "proposal" | "observation";
  state: "active" | "tentative" | "deferred" | "abandoned" | "superseded" | "resolved" | "withdrawn"; // Only a problem is resolved.
  text: string;
  sourceId: string; // Opaque. Resolve only after a fresh visibility check.
  decisionId?: string; // Existing manual decision, for deduplication.
  replacedBy?: string; // The item that took its place.
  position?: number; // Of its latest change, in the count of the whole profile.
  isEvidence?: true; // Made by Octave from approvals and Git. No report or edit can change what it says.
}

export interface MemoryFrame {
  version: string; // Opaque concurrency token for this discussion's visible context.
  candidates: readonly MemoryItem[]; // Already scoped. B ranks and filters further.
  excludedIds: readonly string[];
  sent: readonly MemoryRef[]; // Last known delivered set for this exact provider session. Also names what is not visible any more.
  withheld: readonly string[]; // What this exact provider session was started without.
  // Decisions that runs from before there was a record can have brought along, and those runs. Nobody knows which got which.
  older: { ids: readonly string[]; runIds: readonly string[] };
}

export type MemoryEdit =
  | { action: "correct"; text: string }
  | { action: "exclude" | "include" | "withdraw" | "undo" };

export interface MemoryPort {
  // Plain text only. Scope first, then combine FTS matches and standing guidance.
  // Empty query returns scoped defaults. Version and prior delivery are independent of query text.
  read(discussionId: string, sessionId: string | null, query?: string): MemoryFrame;
  source(discussionId: string, ref: MemoryRef): { excerpt: string; entryId: string | null } | null;
  edit(discussionId: string, expectedVersion: string, ref: MemoryRef, edit: MemoryEdit): "saved" | "stale" | "denied";
  // During submission, atomically stage a manifest with the run. Never advance delivery here.
  stage(input: {
    discussionId: string;
    sessionId: string;
    runId: string;
    expectedVersion: string;
    selected: readonly MemoryRef[];
    injected: readonly MemoryRef[];
    characters: number;
    withheld?: readonly string[]; // Only for a new provider session.
  }): "staged" | "stale";
  manifest(discussionId: string, runId: string): { selected: readonly MemoryRef[]; injected: readonly MemoryRef[]; characters: number } | null;
}
