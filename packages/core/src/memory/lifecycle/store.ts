import type { MemoryStore } from "../capture/store.ts";
import type { LifecycleEvent, StoredEvent } from "./events.ts";
import { progressOf, workStateOf, type Approval, type WorkState } from "./progress.ts";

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
    return this.#approvals(discussionId).get(discussionId) ?? [];
  }

  /** The briefs that the plan of a discussion has now, and which of them an approval from before the plan belongs to. */
  plan(discussionId: string) {
    return this.#plans(discussionId).get(discussionId);
  }

  /** How far the work of each discussion is. One that is not here has none. Reads only what is on record, and asks neither Git nor a model. */
  progress(): ReadonlyMap<string, WorkState> {
    const [approvals, plans, states] = [this.#approvals(null), this.#plans(null), this.#workStates()];
    const found = new Map([...approvals].map(([id, own]): [string, WorkState] => [id, progressOf(own, plans.get(id)) ?? "open"]));
    for (const { id, discussionId, planningId, isBrief } of this.#works()) {
      // A quick fix is work of its own. That of a brief ends with the whole plan.
      const state = isBrief && planningId !== null ? found.get(planningId) : states.get(id);
      if (state !== undefined) found.set(discussionId, state);
    }
    return found;
  }

  #works() {
    return this.#sql.all<{ id: string; discussionId: string; planningId: string | null; revisionId: string | null; isBrief: number }>(
      `SELECT id, discussion_id AS discussionId, planning_discussion_id AS planningId, revision_id AS revisionId, revision_id IS NOT NULL AS isBrief FROM implementations ORDER BY rowid`,
    );
  }

  /** Nothing is remembered here, because a change that fails takes its events back. Most events say nothing about where work ends. */
  #workStates(): ReadonlyMap<string, WorkState> {
    const events = this.#sql
      .all<{ implementationId: string; kind: string; detail: string }>(`SELECT implementation_id AS implementationId, kind, detail FROM memory_lifecycle_events WHERE kind IN ('merged', 'lost', 'reverted', 'partly-reverted', 'restored', 'dropped', 'resumed') ORDER BY id`)
      .map(({ detail, ...row }) => ({ ...row, detail: JSON.parse(detail) }) as LifecycleEvent & { implementationId: string });
    const byWork = Map.groupBy(events, ({ implementationId }) => implementationId);
    return new Map(this.#works().map(({ id }) => [id, workStateOf(byWork.get(id) ?? [])]));
  }

  /** `null` for all discussions. */
  #approvals(discussionId: string | null): Map<string, Approval[]> {
    const rows = this.#sql.all<Omit<Approval, "works"> & { discussionId: string }>(
      `SELECT id, discussion_id AS discussionId, number, title, approved_at AS approvedAt, (SELECT value ->> 'id' FROM json_each(artifacts) WHERE value ->> 'kind' = 'outcome') AS outcomeId
       FROM brief_revisions WHERE ?1 IS NULL OR discussion_id = ?1 ORDER BY number`,
      discussionId,
    );
    const states = this.#workStates();
    const works = Map.groupBy(this.#works(), ({ revisionId }) => revisionId);
    return Map.groupBy(rows.map((row) => ({ ...row, works: (works.get(row.id) ?? []).map(({ id }) => states.get(id)!) })), (row) => row.discussionId);
  }

  #plans(discussionId: string | null) {
    const rows = this.#sql.all<{ id: string; outcomeId: string; originals: string }>(
      `SELECT brief.discussion_id AS id, outcome.value ->> 'id' AS outcomeId,
         (SELECT json_array(value ->> 'originalRevision', json(coalesce(value -> 'earlier', '[]'))) FROM json_each(brief.content, '$.plan.history') WHERE key = outcome.value ->> 'id') AS originals
       FROM briefs AS brief, json_each(brief.content, '$.plan.outcomes') AS outcome WHERE ?1 IS NULL OR brief.discussion_id = ?1`,
      discussionId,
    );
    return new Map(
      [...Map.groupBy(rows, ({ id }) => id)].map(([id, own]) => [
        id,
        { outcomeIds: new Set(own.map(({ outcomeId }) => outcomeId)), originals: new Map(own.flatMap(({ outcomeId, originals }) => (JSON.parse(originals ?? "[]") as (string | string[] | null)[]).flat().flatMap((id): [string, string][] => (id === null ? [] : [[id, outcomeId]])))) },
      ]),
    );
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
