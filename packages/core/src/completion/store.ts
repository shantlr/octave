import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { CleanupState, Completion, CompletionIssue, DeliveryMode, RepositoryDelivery } from "@octave/contracts";

/** Everything that was approved. Written before Git changes anything. */
export interface MergeIntent {
  id: string;
  implementationId: string;
  kind: "fast-forward" | "merge";
  sourceRef: string;
  source: string;
  targetRef: string;
  target: string;
  result: string;
  tree: string;
}

export interface StoredCompletion extends MergeIntent {
  status: Completion["status"] | "not-merged";
  issue: CompletionIssue | null;
  mergedAt: string | null;
  cleanup: CleanupState;
  cleanupIssue: CompletionIssue | null;
}

type Progress = Pick<StoredCompletion, "status" | "issue" | "mergedAt" | "cleanup" | "cleanupIssue">;

const columnOf: Record<keyof Progress, string> = { status: "status", issue: "issue", mergedAt: "merged_at", cleanup: "cleanup", cleanupIssue: "cleanup_issue" };
const select = `SELECT id, implementation_id AS implementationId, kind, source_ref AS sourceRef, source, target_ref AS targetRef, target, result, tree, status, issue, merged_at AS mergedAt,
  cleanup, cleanup_issue AS cleanupIssue FROM implementation_completions`;

/** The merges of a profile and the settings for them. The connection belongs to the store of the core. */
export class CompletionStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  delivery(repositoryId: string): RepositoryDelivery | null {
    const row = this.#database.prepare(`SELECT mode, target_ref AS targetRef, removes_checkout AS removesCheckout FROM repository_delivery WHERE repository_id = ?`).get(repositoryId) as { mode: DeliveryMode | null; targetRef: string | null; removesCheckout: number } | undefined;
    return row ? { mode: row.mode, targetRef: row.targetRef, removesCheckout: row.removesCheckout === 1 } : null;
  }

  saveDelivery(repositoryId: string, { mode, targetRef, removesCheckout }: RepositoryDelivery) {
    this.#database
      .prepare(`INSERT INTO repository_delivery (repository_id, mode, target_ref, removes_checkout) VALUES (?, ?, ?, ?) ON CONFLICT (repository_id) DO UPDATE SET mode = excluded.mode, target_ref = excluded.target_ref, removes_checkout = excluded.removes_checkout`)
      .run(repositoryId, mode, targetRef, Number(removesCheckout));
  }

  add({ id, implementationId, kind, sourceRef, source, targetRef, target, result, tree }: MergeIntent, cleanup: CleanupState) {
    this.#database
      .prepare(
        `INSERT INTO implementation_completions (id, implementation_id, kind, source_ref, source, target_ref, target, result, tree, created_at, status, cleanup)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'merging', ?)`,
      )
      .run(id, implementationId, kind, sourceRef, source, targetRef, target, result, tree, new Date().toISOString(), cleanup);
  }

  update(id: string, changes: Partial<Progress>) {
    const entries = Object.entries(changes) as [keyof Progress, SQLInputValue | CompletionIssue][];
    const values = entries.map(([, value]) => (typeof value === "object" && value !== null ? JSON.stringify(value) : (value as SQLInputValue)));
    this.#database.prepare(`UPDATE implementation_completions SET ${entries.map(([name]) => `${columnOf[name]} = ?`).join(", ")} WHERE id = ?`).run(...values, id);
  }

  /** Also one that did not happen. */
  find(id: string) {
    return this.#read(`${select} WHERE id = ?`, id)[0];
  }

  /** The one that counts. */
  current(implementationId: string) {
    return this.#read(`${select} WHERE implementation_id = ? AND status <> 'not-merged'`, implementationId)[0];
  }

  /** What an earlier Octave did not finish. A cleanup with an issue waits for the person instead. */
  unfinished() {
    return this.#read(`${select} WHERE status = 'merging' OR (status = 'merged' AND cleanup = 'pending' AND cleanup_issue IS NULL) ORDER BY rowid`);
  }

  /** Those that Octave merged itself, with the project whose waiting time counts. */
  merged() {
    const projects = new Map((this.#database.prepare(`SELECT i.id, d.home_project_id AS projectId FROM implementations i JOIN discussions d ON d.id = i.discussion_id`).all() as { id: string; projectId: string }[]).map(({ id, projectId }) => [id, projectId]));
    return this.#read(`${select} WHERE status = 'merged' ORDER BY rowid`).map((completion) => ({ ...completion, projectId: projects.get(completion.implementationId)! }));
  }

  view(implementationId: string): Completion | null {
    const found = this.current(implementationId);
    if (!found || found.status === "not-merged") return null;
    const { id, status, targetRef, source, target, result, mergedAt, issue, cleanup, cleanupIssue } = found;
    return { operationId: id, status, targetRef, source, target, result, mergedAt, issue, cleanup: { state: cleanup, issue: cleanupIssue } };
  }

  #read(sql: string, value?: string): StoredCompletion[] {
    const rows = (value === undefined ? this.#database.prepare(sql).all() : this.#database.prepare(sql).all(value)) as unknown as (Omit<StoredCompletion, "issue" | "cleanupIssue"> & { issue: string | null; cleanupIssue: string | null })[];
    const parse = (text: string | null) => (text === null ? null : (JSON.parse(text) as CompletionIssue));
    return rows.map((row) => ({ ...row, issue: parse(row.issue), cleanupIssue: parse(row.cleanupIssue) }));
  }
}
