import type { MemoryStore } from "../capture/store.ts";
import type { LifecycleEvent, StoredEvent } from "./events.ts";

export interface Comments {
  runId: string;
  /** The message in the middle of the run that brought them, if they did not come with its first one. */
  steerId: string | null;
  count: number;
  heads: string[];
}

/** The evidence of a profile. It is only ever added to. */
export class LifecycleStore {
  readonly #sql: MemoryStore["sql"];

  constructor(memory: MemoryStore) {
    this.#sql = memory.sql;
  }

  events(implementationId: string): StoredEvent[] {
    return this.#sql
      .all<{ id: number; kind: string; detail: string; at: string }>(`SELECT id, kind, detail, at FROM memory_lifecycle_events WHERE implementation_id = ? ORDER BY id`, implementationId)
      .map(({ detail, ...row }) => ({ ...row, detail: JSON.parse(detail) }) as StoredEvent);
  }

  /** False when this is known already. Without a key, the event counts each time. */
  add(implementationId: string, event: LifecycleEvent, { key, at = new Date().toISOString() }: { key?: string; at?: string } = {}) {
    const witness = event.kind === "launched" || event.kind === "started" ? "octave" : ["commented", "viewed", "dropped", "resumed"].includes(event.kind) ? "person" : "git";
    return this.#insert({ implementationId, revisionId: null, key: `${implementationId}:${key ?? `${event.kind}:${this.events(implementationId).length}`}`, kind: event.kind, witness, detail: event.detail, at });
  }

  addApproval(revisionId: string, at: string) {
    return this.#insert({ implementationId: null, revisionId, key: `approved:${revisionId}`, kind: "approved", witness: "person", detail: {}, at });
  }

  /** Discussions with approved briefs. */
  planned() {
    return this.#sql.all<{ id: string }>(`SELECT DISTINCT discussion_id AS id FROM brief_revisions`).map(({ id }) => id);
  }

  /** The approved briefs of a discussion in order, without their text. */
  approvals(discussionId: string) {
    return this.#sql.all<{ id: string; number: number; title: string; approvedAt: string }>(`SELECT id, number, title, approved_at AS approvedAt FROM brief_revisions WHERE discussion_id = ? ORDER BY number`, discussionId);
  }

  launchedAt(implementationId: string) {
    return this.#sql.get<{ at: string }>(`SELECT created_at AS at FROM implementations WHERE id = ?`, implementationId)!.at;
  }

  /** Comments on code that an agent got, by the message that brought them. */
  sentComments(discussionId: string): Comments[] {
    return this.#sql
      .all<{ runId: string; steerId: string | null; count: number; heads: string }>(`SELECT run_id AS runId, steer_id AS steerId, count(*) AS count, json_group_array(DISTINCT head) FILTER (WHERE head IS NOT NULL) AS heads FROM code_comments WHERE discussion_id = ? AND run_id IS NOT NULL GROUP BY run_id, steer_id ORDER BY min(rowid)`, discussionId)
      .map(({ heads, ...row }) => ({ ...row, heads: JSON.parse(heads) as string[] }));
  }

  #insert({ implementationId, revisionId, key, kind, witness, detail, at }: { implementationId: string | null; revisionId: string | null; key: string; kind: string; witness: string; detail: object; at: string }) {
    return this.#sql.run(`INSERT INTO memory_lifecycle_events (implementation_id, revision_id, key, kind, witness, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`, implementationId, revisionId, key, kind, witness, JSON.stringify(detail), at) > 0;
  }
}
