import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { CompletionStore } from "../completion/store.ts";
import { reviewTreeWidths, type CodeComment, type ProjectRepository, type ReviewView } from "@octave/contracts";

const commentColumns = `id, discussion_id AS discussionId, repository_id AS repositoryId, repository_name AS repositoryName, path, side,
  start_line AS start, end_line AS "end", excerpt, head, base, version, text, is_added AS isAdded`;
const isUnsent = `run_id IS NULL AND steer_id IS NULL`;
const isInDraft = `${isUnsent} AND is_added = 1`;

type CommentRow = Omit<CodeComment, "revision" | "isAdded"> & { head: string | null; base: string | null; version: string; isAdded: number };
const readComment = ({ head, base, version, isAdded, ...row }: CommentRow): CodeComment => ({ ...row, revision: { head, version, ...(base !== null && { base }) }, isAdded: isAdded === 1 });

/** The review tables of a profile. The connection belongs to the store of the core. */
export class ReviewStore {
  readonly #database: DatabaseSync;
  readonly #completions: CompletionStore;

  constructor(database: DatabaseSync, completions: CompletionStore) {
    this.#database = database;
    this.#completions = completions;
  }

  repositories(projectId?: string): ProjectRepository[] {
    const rows = this.#all(`SELECT id, project_id AS projectId, path FROM project_repositories WHERE removed_at IS NULL AND project_id = coalesce(?, project_id) ORDER BY position, rowid`, projectId ?? null) as Omit<ProjectRepository, "name">[];
    return rows.map((row) => {
      const delivery = this.#completions.delivery(row.id);
      return { ...row, name: basename(row.path) || row.path, ...(delivery && { delivery }) };
    });
  }

  /** Also one that left its project. */
  findRepository(id: string): ProjectRepository | undefined {
    const row = this.#all(`SELECT id, project_id AS projectId, path FROM project_repositories WHERE id = ?`, id)[0] as Omit<ProjectRepository, "name"> | undefined;
    return row && { ...row, name: basename(row.path) || row.path };
  }

  /** The list in this order. A path that was in it before gets its old ID back. */
  setRepositories(projectId: string, paths: string[]) {
    this.#run(`UPDATE project_repositories SET removed_at = ? WHERE project_id = ? AND removed_at IS NULL`, new Date().toISOString(), projectId);
    paths.forEach((path, position) =>
      this.#run(`INSERT INTO project_repositories (id, project_id, path, position) VALUES (?, ?, ?, ?) ON CONFLICT (project_id, path) DO UPDATE SET position = excluded.position, removed_at = NULL`, `repository-${randomUUID()}`, projectId, path, position),
    );
  }

  place(discussionId: string) {
    return this.#all(`SELECT repository_id AS repositoryId, view, path FROM reviews WHERE discussion_id = ?`, discussionId)[0] as { repositoryId: string; view: ReviewView; path: string | null } | undefined;
  }

  savePlace(discussionId: string, repositoryId: string, view: ReviewView, path: string | null) {
    this.#run(`INSERT INTO reviews (discussion_id, repository_id, view, path) VALUES (?, ?, ?, ?) ON CONFLICT (discussion_id) DO UPDATE SET repository_id = excluded.repository_id, view = excluded.view, path = excluded.path`, discussionId, repositoryId, view, path);
  }

  /** The viewed versions of each path. */
  viewed(discussionId: string, repositoryId: string) {
    const rows = this.#all(`SELECT path, version FROM viewed_files WHERE discussion_id = ? AND repository_id = ?`, discussionId, repositoryId) as { path: string; version: string }[];
    const versions = new Map<string, Set<string>>();
    for (const { path, version } of rows) versions.set(path, (versions.get(path) ?? new Set()).add(version));
    return versions;
  }

  /** Taking the mark away also forgets the older versions, which would otherwise make the file look changed since then. */
  setViewed(discussionId: string, repositoryId: string, path: string, version: string, isViewed: boolean) {
    if (isViewed) this.#run(`INSERT INTO viewed_files (discussion_id, repository_id, path, version) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`, discussionId, repositoryId, path, version);
    else this.#run(`DELETE FROM viewed_files WHERE discussion_id = ? AND repository_id = ? AND path = ?`, discussionId, repositoryId, path);
  }

  treeWidth() {
    const row = this.#all(`SELECT tree_width AS width FROM review_settings`)[0] as { width: number } | undefined;
    return row?.width ?? reviewTreeWidths.initial;
  }

  saveTreeWidth(width: number) {
    this.#run(`INSERT INTO review_settings (only_row, tree_width) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET tree_width = excluded.tree_width`, width);
  }

  findComment(id: string) {
    const row = this.#all(`SELECT ${commentColumns}, ${isUnsent} AS isUnsent FROM code_comments WHERE id = ?`, id)[0] as (CommentRow & { isUnsent: number }) | undefined;
    if (!row) return undefined;
    const { isUnsent: unsent, ...comment } = row;
    return { comment: readComment(comment), isSent: unsent === 0 };
  }

  /** Only the note changes later, never what it is about. */
  saveComment({ id, discussionId, repositoryId, repositoryName, path, side, start, end, excerpt, revision, text, isAdded }: CodeComment) {
    this.#run(
      `INSERT INTO code_comments (id, discussion_id, repository_id, repository_name, path, side, start_line, end_line, excerpt, head, base, version, text, is_added) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET text = excluded.text, is_added = excluded.is_added`,
      id,
      discussionId,
      repositoryId,
      repositoryName,
      path,
      side,
      start,
      end,
      excerpt,
      revision.head,
      revision.base ?? null,
      revision.version,
      text,
      Number(isAdded),
    );
  }

  /** Returns how many there were. A sent comment stays. */
  removeComment(discussionId: string, id: string) {
    return this.#run(`DELETE FROM code_comments WHERE id = ? AND discussion_id = ? AND ${isUnsent}`, id, discussionId);
  }

  /** Everything that was not sent, also what is still being written. */
  unsentComments(discussionId: string) {
    return this.#comments(`WHERE discussion_id = ? AND ${isUnsent}`, discussionId);
  }

  /** Of these discussions, or of all. */
  draftComments(ids?: readonly string[]) {
    return this.#comments(`WHERE ${isInDraft} ${ids ? "AND discussion_id IN (SELECT value FROM json_each(?))" : ""}`, ...(ids ? [JSON.stringify(ids)] : []));
  }

  /** The next four mirror what the store does with comments on replies. */
  markSent(discussionId: string, ids: string[], runId: string) {
    return this.#take(`run_id`, runId, discussionId, ids);
  }

  giveToSteer(discussionId: string, ids: string[], steerId: string) {
    return this.#take(`steer_id`, steerId, discussionId, ids);
  }

  setSteerRead(steerId: string, runId: string) {
    this.#run(`UPDATE code_comments SET run_id = ? WHERE steer_id = ?`, runId, steerId);
  }

  releaseComments(steerId: string) {
    return (this.#all(`UPDATE code_comments SET steer_id = NULL WHERE steer_id = ? AND run_id IS NULL RETURNING ${commentColumns}`, steerId) as CommentRow[]).map(readComment);
  }

  /** Returns the IDs of those that were in the draft. */
  #take(column: "run_id" | "steer_id", value: string, discussionId: string, ids: string[]) {
    const rows = this.#all(`UPDATE code_comments SET ${column} = ? WHERE discussion_id = ? AND ${isInDraft} AND id IN (SELECT value FROM json_each(?)) RETURNING id`, value, discussionId, JSON.stringify(ids)) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  #comments(where: string, ...values: SQLInputValue[]) {
    return (this.#all(`SELECT ${commentColumns} FROM code_comments ${where} ORDER BY rowid`, ...values) as CommentRow[]).map(readComment);
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    return Number(this.#database.prepare(sql).run(...values).changes);
  }

  #all(sql: string, ...values: SQLInputValue[]): unknown[] {
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row }));
  }
}
