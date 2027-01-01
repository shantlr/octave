import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { DesignComment, CommentTarget } from "@octave/contracts";

/** Without a reference to the revision: a page can leave the workspace while a comment on it waits or was sent. */
export const designCommentsMigration = `
  CREATE TABLE IF NOT EXISTS design_comments (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    revision_id TEXT NOT NULL,
    digest TEXT,
    label TEXT NOT NULL,
    title TEXT NOT NULL,
    path TEXT,
    target TEXT NOT NULL,
    text TEXT NOT NULL,
    -- As for passage_comments: the run or the message that took it out of the draft.
    run_id TEXT REFERENCES runs (id),
    steer_id TEXT REFERENCES steers (id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS unsent_design_comments ON design_comments (discussion_id) WHERE run_id IS NULL AND steer_id IS NULL;
`;

const columns = `id, discussion_id AS discussionId, revision_id AS revisionId, digest, label, title, path, target, text`;
const inDraft = `run_id IS NULL AND steer_id IS NULL`;

type Row = Omit<DesignComment, "target"> & { target: string };
const read = ({ target, ...row }: Row): DesignComment => ({ ...row, target: JSON.parse(target) as CommentTarget });

/** Comments on mockups. They go through a draft as comments on replies do. */
export class DesignCommentStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  find(id: string) {
    const row = this.#all(`SELECT ${columns}, ${inDraft} AS isInDraft FROM design_comments WHERE id = ?`, id)[0] as (Row & { isInDraft: number }) | undefined;
    if (!row) return undefined;
    const { isInDraft, ...comment } = row;
    return { comment: read(comment), isSent: isInDraft === 0 };
  }

  save({ id, discussionId, revisionId, digest, label, title, path, target, text }: DesignComment) {
    this.#database
      .prepare(`INSERT INTO design_comments (id, discussion_id, revision_id, digest, label, title, path, target, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET discussion_id = excluded.discussion_id, text = excluded.text, target = excluded.target`)
      .run(id, discussionId, revisionId, digest, label, title, path, JSON.stringify(target), text);
  }

  /** Returns how many there were. A sent comment stays. */
  remove(discussionId: string, id: string) {
    return Number(this.#database.prepare(`DELETE FROM design_comments WHERE id = ? AND discussion_id = ? AND ${inDraft}`).run(id, discussionId).changes);
  }

  /** Brings those that wait in one draft to another. Returns them. */
  move(fromId: string, toId: string) {
    return (this.#all(`UPDATE design_comments SET discussion_id = ? WHERE discussion_id = ? AND ${inDraft} RETURNING ${columns}`, toId, fromId) as Row[]).map(read);
  }

  /** Of these discussions, or of all. */
  drafts(ids?: readonly string[]) {
    return (this.#all(`SELECT ${columns} FROM design_comments WHERE ${inDraft} ${ids ? "AND discussion_id IN (SELECT value FROM json_each(?))" : ""} ORDER BY rowid`, ...(ids ? [JSON.stringify(ids)] : [])) as Row[]).map(read);
  }

  markSent(discussionId: string, ids: string[], runId: string) {
    return this.#take("run_id", runId, discussionId, ids);
  }

  giveToSteer(discussionId: string, ids: string[], steerId: string) {
    return this.#take("steer_id", steerId, discussionId, ids);
  }

  setSteerRead(steerId: string, runId: string) {
    this.#database.prepare(`UPDATE design_comments SET run_id = ? WHERE steer_id = ?`).run(runId, steerId);
  }

  /** Back into the draft. */
  release(steerId: string) {
    return (this.#all(`UPDATE design_comments SET steer_id = NULL WHERE steer_id = ? AND run_id IS NULL RETURNING ${columns}`, steerId) as Row[]).map(read);
  }

  /** Returns the IDs of those that were in the draft. */
  #take(column: "run_id" | "steer_id", value: string, discussionId: string, ids: string[]) {
    const rows = this.#all(`UPDATE design_comments SET ${column} = ? WHERE discussion_id = ? AND ${inDraft} AND id IN (SELECT value FROM json_each(?)) RETURNING id`, value, discussionId, JSON.stringify(ids)) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  #all(sql: string, ...values: SQLInputValue[]): unknown[] {
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row }));
  }
}
