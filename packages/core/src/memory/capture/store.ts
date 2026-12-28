import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { maxKnowledgeLength, storableText, type DecisionRecord, type MemorySettings, type ReplyKnowledge, type ReplyKnowledgeItem, type WorkspaceChange } from "@octave/contracts";
import type { DecisionEvidence, QuotedPassage } from "../../decision-evidence.ts";
import type { MemoryEdit, MemoryFrame, MemoryItem, MemoryPort, MemoryRef, MemoryScope } from "../contract.ts";
import { Sql } from "./sql.ts";
import { isAboutWork, wordsOf } from "./words.ts";

type State = MemoryItem["state"];
type Cause = "captured" | "superseded" | "written" | "corrected" | "withdrawn" | "undone" | "restored" | "observed" | "resolved";

interface CurrentRow {
  id: string;
  revision: number;
  scope: MemoryScope["kind"];
  discussionId: string | null;
  projectIds: string | null;
  topic: string;
  kind: MemoryItem["kind"];
  decisionId: string | null;
  state: State;
  text: string;
  sourceId: string;
  cause: Cause;
  position: number;
  replacedBy: string | null;
  isEvidence: number;
}

export interface SampleKnowledge extends Pick<MemoryItem, "id" | "scope" | "topic" | "kind" | "state" | "text"> {
  source: { discussionId: string; excerpt: string; entryId: string | null };
}

/** With what a report has to respect. */
export interface KnownItem extends MemoryItem {
  cause: Cause;
  /** When the current revision was made. */
  position: number;
  /** When the person last changed it. `null` if only reports did. */
  touchedAt: number | null;
  /** Every place that one of its revisions came from. */
  places: (Pick<DecisionEvidence, "messageId" | "commentId" | "start" | "end"> & { position: number })[];
  /** Of the message whose item took its place, on the clock of the messages. */
  replacedAt: number | null;
  /** The discussion of its first source. */
  origin: string;
  /** The message of its first source. A decision that the person wrote down has only that, and no place in it. */
  sourceEntryId: string | null;
}

export interface NewItem {
  scope: MemoryScope;
  topic: string;
  kind: MemoryItem["kind"];
  state: Exclude<State, "superseded" | "resolved" | "withdrawn">;
  text: string;
  evidence: DecisionEvidence;
  /** Of the message that it comes from. */
  position: number;
  /** The items whose place it takes. */
  replaces: readonly MemoryRef[];
}

/** Enough to choose from, and few enough to read for each message. */
export const readLimits = { matches: 40, standing: 300, others: 40, evidence: 40, words: 32, messages: 6 } as const;

/** What Octave notes about approvals and implementations grows with every piece of work, so it never shares a limit with the rest. */
const isEvidence = `EXISTS (SELECT 1 FROM memory_lifecycle_items WHERE item_id = item.id)`;

const currentColumns = `item.id, item.revision, item.scope, item.discussion_id AS discussionId, item.topic, item.kind, item.decision_id AS decisionId, item.state, item.text, item.source_id AS sourceId, item.cause, item.position, item.replaced_by AS replacedBy,
  EXISTS (SELECT 1 FROM memory_lifecycle_items WHERE item_id = item.id) AS isEvidence,
  (SELECT json_group_array(project_id) FROM (SELECT project_id FROM memory_item_projects WHERE item_id = item.id ORDER BY project_id)) AS projectIds`;

/**
 * `?1` is the discussion. Linked projects give nothing: a shared discussion is no permission to read the memory of both. An
 * implementation has its scope in front of every session, so it does not hear about itself.
 */
const visible = `(NOT EXISTS (SELECT 1 FROM memory_lifecycle_items AS own JOIN implementations AS work ON work.id = own.implementation_id OR work.revision_id = own.revision_id WHERE own.item_id = item.id AND work.discussion_id = ?1) AND (item.scope = 'personal' OR (item.scope = 'discussion' AND item.discussion_id = ?1) OR (item.scope IN ('project', 'shared')
  AND EXISTS (SELECT 1 FROM memory_item_projects WHERE item_id = item.id AND project_id = (SELECT home_project_id FROM discussions WHERE id = ?1)))))`;

const byPerson = new Set<Cause>(["written", "corrected", "withdrawn", "undone", "restored"]);

/** What the person settled, across discussions. Every read and edit checks again what the discussion may see. */
export class MemoryStore implements MemoryPort {
  readonly #sql: Sql;
  #decisions: WorkspaceChange[] = [];
  #isChanged = false;
  /** Without the index, the person still gets everything that is in force. */
  #hasIndex = true;

  constructor(database: DatabaseSync) {
    this.#sql = new Sql(database);
    this.#repairIndex();
  }

  get sql() {
    return this.#sql;
  }

  /** What windows have to hear about, the memory last. The core asks for it in the same change. */
  takeChanges(): WorkspaceChange[] {
    const changes: WorkspaceChange[] = [...this.#decisions, ...(this.#isChanged ? [{ type: "memory.changed" as const }] : [])];
    this.#decisions = [];
    this.#isChanged = false;
    return changes;
  }

  /** `undefined` while the person never chose anything. */
  settings(): MemorySettings | undefined {
    const row = this.#sql.get<{ isCapturing: number; backgroundTokens: number }>(`SELECT is_capturing AS isCapturing, background_tokens AS backgroundTokens FROM memory_settings`);
    return row && { ...row, isCapturing: row.isCapturing === 1 };
  }

  saveSettings({ isCapturing, backgroundTokens }: MemorySettings) {
    this.#sql.run(
      `INSERT INTO memory_settings (only_row, is_capturing, background_tokens) VALUES (1, ?, ?) ON CONFLICT (only_row) DO UPDATE SET is_capturing = excluded.is_capturing, background_tokens = excluded.background_tokens`,
      Number(isCapturing),
      backgroundTokens,
    );
  }

  /** Whoever shows what the memory has or uses should ask again. */
  touch() {
    this.#isChanged = true;
  }

  /** Knowledge of a sample workspace. What is there already stays as the person left it. */
  addSample({ id, scope, topic, kind, state, text, source }: SampleKnowledge) {
    if (this.#byId(id)) return;
    this.#addItem(id, { scope, topic, kind, decisionId: null });
    const sourceId = this.#addSource(id, source.discussionId, { excerpt: source.excerpt, entryId: source.entryId, position: this.#sql.tick() });
    this.#append({ id, revision: 0, topic }, { state, text, sourceId, cause: "captured" });
  }

  read(discussionId: string, sessionId: string | null, query = ""): MemoryFrame {
    const excludedIds = this.#excluded(discussionId);
    const sent = sessionId === null ? [] : this.#sent(discussionId, sessionId);
    const older = this.#older(discussionId);
    const manifests = this.#sql.all<{ injected: string; selected: string }>(`SELECT injected, selected FROM memory_manifests WHERE discussion_id = ?`, discussionId);
    const known = manifests.flatMap(({ injected, selected }) => [...parseRefs(injected), ...parseRefs(selected)]);
    // What an agent was told stays readable, so a later "no longer in force" is no surprise.
    const needed = [...new Set([...sent, ...known].map(({ id }) => id).concat(excludedIds, older.ids, this.#takenBack(discussionId)))];
    const rows = [
      ...this.#search(discussionId, query),
      ...this.#current(discussionId, `item.state = 'active' AND item.kind IN ('decision', 'preference')`, readLimits.standing),
      ...this.#current(discussionId, `item.state = 'active' AND item.cause = 'corrected'`, readLimits.standing),
      // Also without a word in common, so that the person sees what was dropped. What an agent gets of it is decided later.
      ...this.#current(discussionId, `item.state <> 'withdrawn' AND NOT ${isEvidence}`, readLimits.others),
      ...this.#current(discussionId, `item.state <> 'withdrawn' AND ${isEvidence}`, readLimits.evidence),
      ...this.#sql.all<CurrentRow>(`SELECT ${currentColumns} FROM memory_current AS item WHERE item.id IN (SELECT value FROM json_each(?2)) AND ${visible}`, discussionId, JSON.stringify(needed)),
    ];
    const candidates = [...new Map(rows.map((row) => [row.id, toItem(row)])).values()];
    return { version: this.#version(discussionId, excludedIds), candidates, excludedIds, sent, withheld: sessionId === null ? [] : this.#withheld(sessionId), older };
  }

  /** Of the person, the newest first. */
  latestMessages(discussionId: string) {
    return this.#sql.all<{ text: string }>(`SELECT text FROM entries WHERE discussion_id = ? AND role = 'user' ORDER BY position DESC LIMIT ${readLimits.messages}`, discussionId).map(({ text }) => text);
  }

  source(discussionId: string, ref: MemoryRef) {
    if (!this.#find(discussionId, ref.id)) return null;
    // Whoever may read a shared or personal statement may still not see where it was said.
    const row = this.#sql.get<{ excerpt: string; quote: string | null; entryId: string | null }>(
      `SELECT source.excerpt, source.quote, source.entry_id AS entryId
       FROM memory_revisions AS revision JOIN memory_sources AS source ON source.id = revision.source_id JOIN discussions AS origin ON origin.id = source.discussion_id
       WHERE revision.item_id = ? AND revision.revision = ? AND origin.home_project_id = (SELECT home_project_id FROM discussions WHERE id = ?)`,
      ref.id,
      ref.revision,
      discussionId,
    );
    if (!row) return null;
    const quote = row.quote === null ? null : (JSON.parse(row.quote) as QuotedPassage);
    // "Yes" means nothing without the passage that it is about.
    return { excerpt: quote ? `On “${quote.text}”:\n${row.excerpt}` : row.excerpt, entryId: row.entryId };
  }

  /** Belongs into a change of the core, which then tells the windows. */
  edit(discussionId: string, expectedVersion: string, ref: MemoryRef, edit: MemoryEdit): "saved" | "stale" | "denied" {
    return this.#sql.atomic(() => {
      const item = this.#find(discussionId, ref.id);
      if (!item) return "denied";
      if (item.revision !== ref.revision || this.#version(discussionId, this.#excluded(discussionId)) !== expectedVersion) return "stale";
      if (edit.action === "exclude" || edit.action === "include") {
        if (edit.action === "exclude") this.#sql.run(`INSERT INTO memory_exclusions (discussion_id, item_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, discussionId, item.id);
        else this.#sql.run(`DELETE FROM memory_exclusions WHERE discussion_id = ? AND item_id = ?`, discussionId, item.id);
        this.#isChanged = true;
        return "saved";
      }
      const next = this.#nextRevision(discussionId, item, edit);
      if (!next) return "denied";
      this.#append(item, next);
      this.#saveDecision(item, next);
      return "saved";
    });
  }

  stage({ discussionId, sessionId, runId, expectedVersion, selected, injected, characters, withheld = [] }: Parameters<MemoryPort["stage"]>[0]): "staged" | "stale" {
    return this.#sql.atomic(() => {
      const existing = this.#sql.get<{ deliveredAt: number | null }>(`SELECT delivered_at AS deliveredAt FROM memory_manifests WHERE run_id = ?`, runId);
      if (existing && existing.deliveredAt !== null) return "stale";
      if (this.#version(discussionId, this.#excluded(discussionId)) !== expectedVersion) return "stale";
      const isCurrent = (ref: MemoryRef) => this.#find(discussionId, ref.id)?.revision === ref.revision;
      if (![...selected, ...injected].every(isCurrent)) return "stale";
      this.#sql.run(
        `INSERT INTO memory_manifests (run_id, discussion_id, session_id, selected, injected, characters) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (run_id) DO UPDATE SET session_id = excluded.session_id, selected = excluded.selected, injected = excluded.injected, characters = excluded.characters WHERE discussion_id = excluded.discussion_id`,
        runId,
        discussionId,
        sessionId,
        renderRefs(selected),
        renderRefs(injected),
        characters,
      );
      for (const id of withheld) this.#sql.run(`INSERT INTO memory_withheld (session_id, item_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, sessionId, id);
      return "staged";
    });
  }

  manifest(discussionId: string, runId: string) {
    const row = this.#sql.get<{ selected: string; injected: string; characters: number }>(`SELECT selected, injected, characters FROM memory_manifests WHERE discussion_id = ? AND run_id = ?`, discussionId, runId);
    if (!row) return null;
    // Only references, also of what the discussion may no longer see. Whoever cannot find one knows that it was taken away.
    return { selected: parseRefs(row.selected), injected: parseRefs(row.injected), characters: row.characters };
  }

  /** From the records of delivery and capture alone, so no agent has to say what it used. */
  project(projectId: string) {
    return this.#sql.all<{ id: string; text: string }>(
      `SELECT item.id, item.text FROM memory_current AS item
       JOIN memory_item_projects AS membership ON membership.item_id = item.id
       WHERE membership.project_id = ? AND item.scope = 'project' AND item.state = 'active'
       ORDER BY item.position DESC`, projectId,
    );
  }

  replies(discussionId: string): ReplyKnowledge[] {
    const manifests = this.#sql.all<{ runId: string; selected: string; injected: string }>(`SELECT run_id AS runId, selected, injected FROM memory_manifests WHERE discussion_id = ? AND delivered_at IS NOT NULL ORDER BY delivered_at`, discussionId);
    const sent = manifests.flatMap(({ runId, selected, injected }) => {
      const inForce = new Set(parseRefs(selected).map(({ id }) => id));
      // Of what holds no longer, the agent only hears a reference and none of the words.
      return parseRefs(injected).filter(({ id }) => inForce.has(id)).map((ref) => ({ ...ref, runId, part: "sent" as const }));
    });
    const saved = this.#sql
      .all<MemoryRef & { runId: string }>(
        `SELECT entry.run_id AS runId, revision.item_id AS id, revision.revision FROM memory_sources AS source
         JOIN memory_revisions AS revision ON revision.item_id = source.item_id AND revision.source_id = source.id AND revision.cause = 'captured'
         JOIN entries AS entry ON entry.id = source.entry_id
         WHERE source.discussion_id = ? AND entry.discussion_id = source.discussion_id ORDER BY revision.position`,
        discussionId,
      )
      .map((ref) => ({ ...ref, part: "saved" as const }));
    const refs = [...sent, ...saved];
    const now = this.#asNow(discussionId, refs);
    const replies = new Map<string, ReplyKnowledge>();
    for (const { runId, part, id, revision } of refs) {
      const item = now.get(keyOf({ id, revision }));
      if (!item) continue;
      const reply = replies.get(runId) ?? { runId, sent: [], saved: [] };
      reply[part].push(item);
      replies.set(runId, reply);
    }
    return [...replies.values()];
  }

  /** How these revisions read today, without what was withdrawn, excluded here or may not be seen. */
  #asNow(discussionId: string, refs: readonly MemoryRef[]) {
    const rows = this.#sql.all<MemoryRef & Pick<CurrentRow, "topic" | "text" | "state"> & { before: string }>(
      `SELECT item.id, earlier.revision, item.topic, item.text, item.state, earlier.text AS before
       FROM memory_revisions AS earlier JOIN memory_current AS item ON item.id = earlier.item_id
       WHERE (earlier.item_id, earlier.revision) IN (SELECT value ->> 'id', value ->> 'revision' FROM json_each(?2))
         AND item.state <> 'withdrawn' AND NOT EXISTS (SELECT 1 FROM memory_exclusions WHERE discussion_id = ?1 AND item_id = item.id) AND ${visible}`,
      discussionId,
      renderRefs(refs),
    );
    return new Map(rows.map(({ id, revision, topic, text, state, before }): [string, ReplyKnowledgeItem] => [keyOf({ id, revision }), { id, topic, text, since: state === "superseded" ? "replaced" : text === before ? "unchanged" : "changed" }]));
  }

  /** The agent showed that it read the prompt of this run. */
  setDelivered(runId: string) {
    if (this.#sql.run(`UPDATE memory_manifests SET delivered_at = ? WHERE run_id = ? AND delivered_at IS NULL`, this.#sql.tick(), runId) > 0) this.#isChanged = true;
  }

  /** Everything that a report of this discussion can repeat, contradict or replace. Evidence is not among it, because no words can change that. */
  known(discussionId: string): KnownItem[] {
    const rows = this.#sql.all<CurrentRow>(`SELECT ${currentColumns} FROM memory_current AS item WHERE item.id NOT IN (SELECT item_id FROM memory_lifecycle_items) AND ${visible} ORDER BY item.position`, discussionId);
    const replacedAt = new Map(
      this.#sql
        .all<{ id: string; position: number }>(`SELECT item.id, max(source.position) AS position FROM memory_current AS item JOIN memory_sources AS source ON source.item_id = item.replaced_by GROUP BY item.id`)
        .map(({ id, position }) => [id, position]),
    );
    const ids = JSON.stringify(rows.map(({ id }) => id));
    const revisions = this.#sql.all<{ itemId: string; cause: Cause; position: number }>(`SELECT item_id AS itemId, cause, position FROM memory_revisions WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY revision`, ids);
    const sources = this.#sql.all<{ itemId: string; discussionId: string; messageId: string | null; commentId: string | null; start: number | null; end: number | null; position: number }>(
      `SELECT item_id AS itemId, discussion_id AS discussionId, entry_id AS messageId, comment_id AS commentId, start_offset AS start, end_offset AS "end", position FROM memory_sources WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
      ids,
    );
    const [revisionsOf, sourcesOf] = [Map.groupBy(revisions, ({ itemId }) => itemId), Map.groupBy(sources, ({ itemId }) => itemId)];
    return rows.map((row) => ({
      ...toItem(row),
      cause: row.cause,
      position: row.position,
      touchedAt: revisionsOf.get(row.id)!.findLast(({ cause }) => byPerson.has(cause))?.position ?? null,
      replacedAt: replacedAt.get(row.id) ?? null,
      origin: sourcesOf.get(row.id)![0]!.discussionId,
      sourceEntryId: sourcesOf.get(row.id)![0]!.messageId,
      places: sourcesOf.get(row.id)!.flatMap(({ messageId, commentId, start, end, position }) => (messageId === null || start === null || end === null ? [] : [{ messageId, commentId, start, end, position }])),
    }));
  }

  /** Saves what a check has let through. */
  add({ scope, topic, kind, state, text, evidence, position, replaces }: NewItem): MemoryRef {
    const id = randomUUID();
    this.#addItem(id, { scope, topic, kind, decisionId: null });
    const sourceId = this.#addSource(id, evidence.discussionId, { ...evidence, entryId: evidence.messageId, runId: evidence.reportedByRunId, position });
    this.#append({ id, revision: 0, topic }, { state, text, sourceId, cause: "captured" });
    for (const replaced of replaces) {
      const old = this.#byId(replaced.id)!;
      this.#append(old, { state: "superseded", text: old.text, sourceId: old.sourceId, cause: "superseded", replacedBy: id });
    }
    return { id, revision: 1 };
  }

  /** The person said that this problem is over. It keeps its words, for whoever asks about it later. */
  resolve({ id }: MemoryRef, evidence: DecisionEvidence, position: number) {
    const problem = this.#byId(id)!;
    const sourceId = this.#addSource(id, evidence.discussionId, { ...evidence, entryId: evidence.messageId, runId: evidence.reportedByRunId, position });
    this.#append(problem, { state: "resolved", text: problem.text, sourceId, cause: "resolved" });
  }

  /** Follows a decision that the person wrote or changed elsewhere. */
  mirror({ id: decisionId, discussionId, sourceEntryId, text, status }: DecisionRecord) {
    const existing = this.#sql.get<CurrentRow>(`SELECT ${currentColumns} FROM memory_current AS item WHERE item.decision_id = ?`, decisionId);
    if (existing?.text === text && existing.state === status) return;
    const id = existing?.id ?? randomUUID();
    if (!existing) this.#addItem(id, { scope: { kind: "discussion", discussionId }, topic: "Decision", kind: "decision", decisionId });
    const sourceId = existing?.text === text ? existing.sourceId : this.#addSource(id, discussionId, { excerpt: text, entryId: sourceEntryId, position: this.#sql.tick() });
    const cause: Cause = !existing ? "written" : existing.state === status ? "corrected" : status === "withdrawn" ? "withdrawn" : "restored";
    this.#append({ id, revision: existing?.revision ?? 0, topic: "Decision" }, { state: status, text, sourceId, cause });
  }

  /** Says what evidence shows about an approved brief or an implementation. A new revision only when the words or the state change. */
  observe(
    subject: { revisionId: string } | { implementationId: string },
    { projectId, discussionId, topic, state, text, excerpt, replacedBy }: { projectId: string; discussionId: string; topic: string; state: State; text: string; excerpt: string; replacedBy?: { id: string } | undefined },
  ) {
    const [column, value] = "revisionId" in subject ? (["revision_id", subject.revisionId] as const) : (["implementation_id", subject.implementationId] as const);
    const itemOf = (id: string) => this.#sql.get<{ id: string }>(`SELECT item_id AS id FROM memory_lifecycle_items WHERE ${column} = ?`, id)?.id;
    const known = itemOf(value);
    const existing = known === undefined ? undefined : this.#byId(known);
    if (existing?.text === text && existing.state === state) return;
    const id = existing?.id ?? randomUUID();
    if (!existing) {
      this.#addItem(id, { scope: { kind: "project", projectId }, topic, kind: "observation", decisionId: null });
      this.#sql.run(`INSERT INTO memory_lifecycle_items (item_id, ${column}) VALUES (?, ?)`, id, value);
    }
    const sourceId = this.#addSource(id, discussionId, { excerpt, entryId: null, position: this.#sql.tick() });
    const successor = replacedBy && itemOf(replacedBy.id);
    this.#append({ id, revision: existing?.revision ?? 0, topic: existing?.topic ?? topic }, { state, text, sourceId, cause: "observed", ...(successor !== undefined && { replacedBy: successor }) });
  }

  /** Makes the index again from the statements. */
  rebuildIndex() {
    this.#sql.atomic(() => {
      this.#sql.run(`DROP TABLE IF EXISTS memory_index`);
      this.#sql.run(`CREATE VIRTUAL TABLE memory_index USING fts5(item_id UNINDEXED, statement, topic, tokenize = "porter unicode61 remove_diacritics 2")`);
      this.#sql.run(`INSERT INTO memory_index (item_id, statement, topic) SELECT id, text, topic FROM memory_current WHERE state <> 'withdrawn'`);
    });
    this.#hasIndex = true;
  }

  #repairIndex() {
    try {
      const statements = `SELECT id, text FROM memory_current WHERE state <> 'withdrawn'`;
      const { isBehind } = this.#sql.get<{ isBehind: number }>(`SELECT EXISTS (${statements} EXCEPT SELECT item_id, statement FROM memory_index) OR (SELECT count(*) FROM memory_index) <> (SELECT count(*) FROM (${statements})) AS isBehind`)!;
      if (isBehind) this.rebuildIndex();
    } catch {
      this.#tryRebuild();
    }
  }

  #tryRebuild() {
    try {
      this.rebuildIndex();
    } catch {
      this.#hasIndex = false;
    }
  }

  #search(discussionId: string, query: string) {
    // Each word is quoted, so nothing in it can act as an operator. Any of them is enough.
    const words = [...new Set(wordsOf(query))].slice(0, readLimits.words);
    if (!this.#hasIndex || words.length === 0) return [];
    try {
      return [`NOT ${isEvidence}`, isEvidence].flatMap((which) =>
        this.#sql.all<CurrentRow>(
          `SELECT ${currentColumns} FROM memory_index JOIN memory_current AS item ON item.id = memory_index.item_id
           WHERE memory_index MATCH ?2 AND item.state <> 'withdrawn' AND ${which} AND ${visible} ORDER BY bm25(memory_index), item.position DESC LIMIT ${readLimits.matches}`,
          discussionId,
          words.map((word) => `"${word.replaceAll('"', '""')}"`).join(" OR "),
        ),
      );
    } catch {
      this.#hasIndex = false;
      return [];
    }
  }

  #current(discussionId: string, where: string, limit: number) {
    return this.#sql.all<CurrentRow>(`SELECT ${currentColumns} FROM memory_current AS item WHERE ${where} AND ${visible} ORDER BY item.position DESC LIMIT ${limit}`, discussionId);
  }

  #find(discussionId: string, id: string) {
    return this.#sql.get<CurrentRow>(`SELECT ${currentColumns} FROM memory_current AS item WHERE item.id = ?2 AND ${visible}`, discussionId, id);
  }

  #byId(id: string) {
    return this.#sql.get<CurrentRow>(`SELECT ${currentColumns} FROM memory_current AS item WHERE item.id = ?`, id);
  }

  #excluded(discussionId: string) {
    return this.#sql.all<{ id: string }>(`SELECT item.id FROM memory_exclusions AS exclusion JOIN memory_items AS item ON item.id = exclusion.item_id WHERE exclusion.discussion_id = ?1 AND ${visible} ORDER BY item.id`, discussionId).map(({ id }) => id);
  }

  /** The latest revision of each item that this very session was given. */
  #sent(discussionId: string, sessionId: string) {
    const rows = this.#sql.all<{ injected: string }>(`SELECT injected FROM memory_manifests WHERE discussion_id = ? AND session_id = ? AND delivered_at IS NOT NULL ORDER BY delivered_at`, discussionId, sessionId);
    return [...new Map(rows.flatMap(({ injected }) => parseRefs(injected)).map((ref) => [ref.id, ref])).values()];
  }

  /** Came from a message of this discussion, so an agent can have read it there, even if no message ever brought it along. What was over from the start, such as an older decision, was never taken back. */
  #takenBack(discussionId: string) {
    return this.#sql
      .all<{ id: string }>(`SELECT DISTINCT item.id FROM memory_sources AS source JOIN memory_current AS item ON item.id = source.item_id WHERE source.discussion_id = ? AND source.entry_id IS NOT NULL AND item.state = 'withdrawn' AND item.revision > 1`, discussionId)
      .map(({ id }) => id);
  }

  #withheld(sessionId: string) {
    return this.#sql.all<{ id: string }>(`SELECT item_id AS id FROM memory_withheld WHERE session_id = ? ORDER BY item_id`, sessionId).map(({ id }) => id);
  }

  /** A run without any delivery comes from before the record. One that a message to a working agent began has the delivery of that message. */
  #older(discussionId: string): MemoryFrame["older"] {
    const ids = this.#sql.all<{ id: string }>(`SELECT item.id FROM memory_older_decisions AS older JOIN memory_items AS item ON item.id = older.item_id WHERE item.discussion_id = ? ORDER BY item.id`, discussionId).map(({ id }) => id);
    if (ids.length === 0) return { ids, runIds: [] };
    const runIds = this.#sql.all<{ id: string }>(`SELECT id FROM runs WHERE discussion_id = ? AND session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM memory_deliveries WHERE run_id = runs.id) ORDER BY rowid`, discussionId).map(({ id }) => id);
    return { ids: runIds.length === 0 ? [] : ids, runIds };
  }

  /** Changes with everything that this discussion can see, and with nothing else. */
  #version(discussionId: string, excludedIds: readonly string[]) {
    const rows = this.#sql.all<{ id: string; revision: number }>(`SELECT item.id, item.revision FROM memory_current AS item WHERE ${visible} ORDER BY item.id`, discussionId);
    return createHash("sha256").update(JSON.stringify([discussionId, rows.map(({ id, revision }) => [id, revision]), excludedIds])).digest("hex").slice(0, 32);
  }

  #nextRevision(discussionId: string, item: CurrentRow, edit: MemoryEdit) {
    if (item.isEvidence === 1) return undefined;
    if (item.scope === "shared" && !this.isFromProjectOf(discussionId, item.id)) return undefined;
    if (edit.action === "correct") {
      const text = storableText(edit.text).trim();
      if (text === "" || text.length > maxKnowledgeLength) return undefined;
      if ((item.scope === "shared" || item.scope === "personal") && this.namesWork(text)) return undefined;
      return { state: "active" as const, text, sourceId: this.#addSource(item.id, discussionId, { excerpt: text, entryId: null, position: this.#sql.tick() }), cause: "corrected" as const };
    }
    const { state, text, sourceId } = item;
    if (edit.action === "withdraw") return state === "withdrawn" ? undefined : { state: "withdrawn" as const, text, sourceId, cause: "withdrawn" as const };
    if (item.cause === "captured" || item.cause === "written") return { state: "withdrawn" as const, text, sourceId, cause: "undone" as const };
    if (item.cause !== "corrected" && item.cause !== "withdrawn" && item.cause !== "resolved") return undefined;
    const before = this.#sql.get<{ state: State; text: string; sourceId: string }>(`SELECT state, text, source_id AS sourceId FROM memory_revisions WHERE item_id = ? AND revision = ?`, item.id, item.revision - 1)!;
    return { ...before, cause: "restored" as const };
  }

  /** The other projects only borrow what is shared with them. */
  isFromProjectOf(discussionId: string, itemId: string) {
    const homeOf = (id: string) => this.#sql.get<{ projectId: string }>(`SELECT home_project_id AS projectId FROM discussions WHERE id = ?`, id)?.projectId;
    const { origin } = this.#sql.get<{ origin: string }>(`SELECT discussion_id AS origin FROM memory_sources WHERE item_id = ? ORDER BY rowid LIMIT 1`, itemId)!;
    return homeOf(origin) === homeOf(discussionId);
  }

  /** Whether a statement says which work it is about. It may not leave its project then. */
  namesWork(text: string, allowed: readonly string[] = []) {
    const names = this.#sql.all<{ name: string }>(`SELECT name FROM projects WHERE id NOT IN (SELECT value FROM json_each(?))`, JSON.stringify(allowed)).map(({ name }) => name);
    return isAboutWork(text, names);
  }

  #saveDecision(item: CurrentRow, { state, text }: { state: State; text: string }) {
    if (item.decisionId === null) return;
    this.#sql.run(`UPDATE decisions SET text = ?, status = ? WHERE id = ?`, text, state === "active" ? "active" : "withdrawn", item.decisionId);
    const decision = this.#sql.get<DecisionRecord>(`SELECT id, discussion_id AS discussionId, source_entry_id AS sourceEntryId, text, rationale, status FROM decisions WHERE id = ?`, item.decisionId)!;
    this.#decisions.push({ type: "decision.changed", decision });
  }

  #addItem(id: string, { scope, topic, kind, decisionId }: Pick<MemoryItem, "scope" | "topic" | "kind"> & { decisionId: string | null }) {
    this.#sql.run(`INSERT INTO memory_items (id, scope, discussion_id, topic, kind, decision_id) VALUES (?, ?, ?, ?, ?, ?)`, id, scope.kind, scope.kind === "discussion" ? scope.discussionId : null, topic, kind, decisionId);
    const projectIds = scope.kind === "project" ? [scope.projectId] : scope.kind === "shared" ? scope.projectIds : [];
    for (const projectId of projectIds) this.#sql.run(`INSERT INTO memory_item_projects (item_id, project_id) VALUES (?, ?)`, id, projectId);
  }

  /** A background request is no run, so nothing is linked then. */
  #addSource(itemId: string, discussionId: string, source: { excerpt: string; entryId: string | null; position: number; commentId?: string | null; start?: number; end?: number; quote?: QuotedPassage | null; runId?: string }) {
    const id = randomUUID();
    this.#sql.run(
      `INSERT INTO memory_sources (id, item_id, discussion_id, entry_id, comment_id, excerpt, start_offset, end_offset, quote, reported_by_run_id, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT id FROM runs WHERE id = ?), ?)`,
      id,
      itemId,
      discussionId,
      source.entryId,
      source.commentId ?? null,
      source.excerpt,
      source.start ?? null,
      source.end ?? null,
      source.quote ? JSON.stringify(source.quote) : null,
      source.runId ?? null,
      source.position,
    );
    return id;
  }

  #append({ id, revision, topic }: Pick<CurrentRow, "id" | "revision" | "topic">, next: { state: State; text: string; sourceId: string; cause: Cause; replacedBy?: string }) {
    this.#sql.run(
      `INSERT INTO memory_revisions (item_id, revision, state, text, source_id, cause, replaced_by, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      revision + 1,
      next.state,
      next.text,
      next.sourceId,
      next.cause,
      next.replacedBy ?? null,
      this.#sql.tick(),
    );
    this.#index(id, topic, next);
    this.#isChanged = true;
  }

  /** The statement is saved, whatever happens to the index. It is made again at the next start. */
  #index(id: string, topic: string, { state, text }: { state: State; text: string }) {
    if (!this.#hasIndex) return;
    try {
      this.#sql.atomic(() => {
        this.#sql.run(`DELETE FROM memory_index WHERE item_id = ?`, id);
        if (state !== "withdrawn") this.#sql.run(`INSERT INTO memory_index (item_id, statement, topic) VALUES (?, ?, ?)`, id, text, topic);
      });
    } catch {
      this.#hasIndex = false;
    }
  }
}

function toItem({ id, revision, scope, discussionId, projectIds, topic, kind, decisionId, state, text, sourceId, position, replacedBy, isEvidence }: CurrentRow): MemoryItem {
  const projects = JSON.parse(projectIds ?? "[]") as string[];
  return { id, revision, scope: scopeOf(scope, discussionId, projects), topic, kind, state, text, sourceId, position, ...(replacedBy !== null && { replacedBy }), ...(decisionId !== null && { decisionId }), ...(isEvidence === 1 && { isEvidence: true as const }) };
}

function scopeOf(kind: MemoryScope["kind"], discussionId: string | null, projectIds: string[]): MemoryScope {
  switch (kind) {
    case "discussion":
      return { kind, discussionId: discussionId! };
    case "project":
      return { kind, projectId: projectIds[0]! };
    case "shared":
      return { kind, projectIds };
    case "personal":
      return { kind };
  }
}

const keyOf = ({ id, revision }: MemoryRef) => `${id}@${revision}`;
const parseRefs = (text: string) => JSON.parse(text) as MemoryRef[];
/** Fields are picked one by one, so a whole item cannot end up in here. */
const renderRefs = (refs: readonly MemoryRef[]) => JSON.stringify(refs.map(({ id, revision }) => ({ id, revision })));
