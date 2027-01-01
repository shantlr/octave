import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { AgentSelection, CleanupState, Completion, CompletionIssue, DeliveryMode, MergeKind, MergeMethod, RepositoryDelivery, RunUsage, UsageScope, UsageSource } from "@octave/contracts";
import type { RunRates } from "../pricing/rates.ts";
import type { StoredUsage } from "../pricing/usage.ts";

/** Everything that was approved. Written before Git changes anything. */
export interface MergeIntent {
  id: string;
  implementationId: string;
  kind: MergeKind;
  sourceRef: string;
  source: string;
  targetRef: string;
  target: string;
  result: string;
  tree: string;
}

export interface StoredCompletion extends MergeIntent {
  gitStarted: number;
  status: Completion["status"] | "not-merged";
  issue: CompletionIssue | null;
  mergedAt: string | null;
  cleanup: CleanupState;
  cleanupIssue: CompletionIssue | null;
}

/** A message for a squash. */
export interface SquashMessage {
  message: string;
  /** The turn that wrote it. */
  runId: string | null;
  /** Names the changes that it describes. `null` while its turn goes on. */
  changes: string | null;
}

/** Octave tries this one again by itself. */
export const runnerUnreachable = "runner-unreachable";

type Progress = Pick<StoredCompletion, "status" | "issue" | "mergedAt" | "cleanup" | "cleanupIssue">;

const columnOf: Record<keyof Progress, string> = { status: "status", issue: "issue", mergedAt: "merged_at", cleanup: "cleanup", cleanupIssue: "cleanup_issue" };
const select = `SELECT id, implementation_id AS implementationId, kind, source_ref AS sourceRef, source, target_ref AS targetRef, target, result, tree, status, issue, merged_at AS mergedAt,
  cleanup, cleanup_issue AS cleanupIssue, git_started AS gitStarted FROM implementation_completions`;

/** The merges of a profile and the settings for them. The connection belongs to the store of the core. */
export class CompletionStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  delivery(repositoryId: string): RepositoryDelivery | null {
    const row = this.#database.prepare(`SELECT mode, target_ref AS targetRef, removes_checkout AS removesCheckout, method FROM repository_delivery WHERE repository_id = ?`).get(repositoryId) as { mode: DeliveryMode | null; targetRef: string | null; removesCheckout: number; method: MergeMethod } | undefined;
    return row ? { mode: row.mode, targetRef: row.targetRef, removesCheckout: row.removesCheckout === 1, method: row.method } : null;
  }

  saveDelivery(repositoryId: string, { mode, targetRef, removesCheckout, method }: RepositoryDelivery) {
    this.#database
      .prepare(`INSERT INTO repository_delivery (repository_id, mode, target_ref, removes_checkout, method) VALUES (?, ?, ?, ?, ?) ON CONFLICT (repository_id) DO UPDATE SET mode = excluded.mode, target_ref = excluded.target_ref, removes_checkout = excluded.removes_checkout, method = excluded.method`)
      .run(repositoryId, mode, targetRef, Number(removesCheckout), method);
  }

  add({ id, implementationId, kind, sourceRef, source, targetRef, target, result, tree }: MergeIntent, cleanup: CleanupState) {
    this.#database
      .prepare(
        `INSERT INTO implementation_completions (id, implementation_id, kind, source_ref, source, target_ref, target, result, tree, created_at, status, cleanup, git_started)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'merging', ?, 0)`,
      )
      .run(id, implementationId, kind, sourceRef, source, targetRef, target, result, tree, new Date().toISOString(), cleanup);
  }

  markGitStarted(id: string) {
    const updated = this.#database.prepare("UPDATE implementation_completions SET git_started=1 WHERE id=? AND status='merging' AND git_started=0").run(id);
    if (updated.changes !== 1) throw new Error("Merge intent is no longer pending");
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

  /** What an earlier Octave did not finish. A cleanup with an issue waits for the person instead, unless only its runner was away. */
  unfinished() {
    return this.#read(`${select} WHERE status = 'merging' OR (status = 'merged' AND cleanup = 'pending' AND (cleanup_issue IS NULL OR json_extract(cleanup_issue, '$.code') = '${runnerUnreachable}')) ORDER BY rowid`);
  }

  /** Those that Octave merged itself, with the project whose waiting time counts. */
  merged() {
    const projects = new Map((this.#database.prepare(`SELECT i.id, d.home_project_id AS projectId FROM implementations i JOIN discussions d ON d.id = i.discussion_id`).all() as { id: string; projectId: string }[]).map(({ id, projectId }) => [id, projectId]));
    return this.#read(`${select} WHERE status = 'merged' ORDER BY rowid`).map((completion) => ({ ...completion, projectId: projects.get(completion.implementationId)! }));
  }

  view(implementationId: string): Completion | null {
    const found = this.current(implementationId);
    if (!found || found.status === "not-merged") return null;
    const { id, status, kind, targetRef, source, target, result, mergedAt, issue, cleanup, cleanupIssue } = found;
    return { operationId: id, status, kind, targetRef, source, target, result, mergedAt, issue, cleanup: { state: cleanup, issue: cleanupIssue } };
  }

  squashMessage(implementationId: string) {
    return this.#database.prepare(`SELECT message, run_id AS runId, changes FROM squash_messages WHERE implementation_id = ?`).get(implementationId) as unknown as SquashMessage | undefined;
  }

  saveSquashMessage(implementationId: string, { message, runId, changes }: SquashMessage) {
    this.#database
      .prepare(`INSERT INTO squash_messages (implementation_id, message, run_id, changes) VALUES (?, ?, ?, ?) ON CONFLICT (implementation_id) DO UPDATE SET message = excluded.message, run_id = excluded.run_id, changes = excluded.changes`)
      .run(implementationId, message, runId, changes);
  }

  readonly activeRequests = new Set<string>();

  addMessageRequest(id: string, discussionId: string, agent: AgentSelection) {
    this.#database.prepare(`INSERT INTO squash_message_requests (id, discussion_id, agent, started_ms) VALUES (?, ?, ?, ?)`).run(id, discussionId, JSON.stringify(agent), Date.now());
    this.activeRequests.add(id);
  }

  setMessageSource(id: string, source: UsageSource) {
    this.#database.prepare(`UPDATE squash_message_requests SET source = ? WHERE id = ?`).run(source, id);
  }

  setMessageUsage(id: string, usage: RunUsage, rates: RunRates | null) {
    this.#database.prepare(`UPDATE squash_message_requests SET usage = ?, rates = ? WHERE id = ?`).run(JSON.stringify(usage), rates && JSON.stringify(rates), id);
  }

  /** Each request had a session of its own. One without a source never began. */
  usageRecords(scope: UsageScope): StoredUsage[] {
    const [where, value] =
      scope === "everything" ? ["1 = 1"]
      : "discussionId" in scope ? ["discussion_id = ?", scope.discussionId]
      : ["discussion_id IN (SELECT id FROM discussions WHERE home_project_id = ?1 UNION SELECT discussion_id FROM discussion_links WHERE project_id = ?1)", scope.projectId];
    const rows = this.#database
      .prepare(`SELECT discussion_id AS discussionId, started_ms AS startedMs, id AS runId, json_extract(agent, '$.backendId') AS backendId, source, usage, rates FROM squash_message_requests WHERE source IS NOT NULL AND ${where} ORDER BY rowid`)
      .all(...(value === undefined ? [] : [value])) as unknown as { discussionId: string; startedMs: number | null; runId: string; backendId: string; source: UsageSource; usage: string | null; rates: string | null }[];
    return rows.filter(row => !this.activeRequests.has(row.runId)).map(({ usage, rates, ...row }) => ({ ...row, usage: usage === null ? null : (JSON.parse(usage) as RunUsage), rates: rates === null ? null : (JSON.parse(rates) as RunRates), turnInSession: 1, previousQuoteUsd: null }));
  }

  #read(sql: string, value?: string): StoredCompletion[] {
    const rows = (value === undefined ? this.#database.prepare(sql).all() : this.#database.prepare(sql).all(value)) as unknown as (Omit<StoredCompletion, "issue" | "cleanupIssue"> & { issue: string | null; cleanupIssue: string | null })[];
    const parse = (text: string | null) => (text === null ? null : (JSON.parse(text) as CompletionIssue));
    return rows.map((row) => ({ ...row, issue: parse(row.issue), cleanupIssue: parse(row.cleanupIssue) }));
  }
}
