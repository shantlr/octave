import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { FeatureBranch, FeatureIssue } from "@octave/contracts";

/** What a window does not get. */
export interface StoredFeature extends FeatureBranch {
  isOpen: boolean;
  operationId: string | null;
  result: string | null;
}

interface Row {
  id: string;
  repositoryId: string;
  ref: string;
  isOpen: number;
  status: "merging" | "merged" | "failed" | null;
  operationId: string | null;
  result: string | null;
  issue: string | null;
}

const select = `SELECT discussion_id AS id, repository_id AS repositoryId, ref, is_open AS isOpen, merge_status AS status, operation_id AS operationId, result, issue FROM feature_branches`;

/** The shared branches of a profile. The connection belongs to the store of the core. */
export class FeatureStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  add({ id, repositoryId, ref }: Pick<FeatureBranch, "id" | "repositoryId" | "ref">, isOpen: boolean) {
    this.#run(`INSERT INTO feature_branches (discussion_id, repository_id, ref, is_open) VALUES (?, ?, ?, ?)`, id, repositoryId, ref, Number(isOpen));
  }

  open(id: string) {
    this.#run(`UPDATE feature_branches SET is_open = 1 WHERE discussion_id = ?`, id);
  }

  remove(id: string) {
    this.#run(`DELETE FROM feature_branches WHERE discussion_id = ?`, id);
  }

  startMerge(id: string, operationId: string, result: string) {
    this.#run(`UPDATE feature_branches SET merge_status = 'merging', operation_id = ?, result = ?, issue = NULL WHERE discussion_id = ?`, operationId, result, id);
  }

  /** Without an issue, main has it. */
  endMerge(id: string, issue: FeatureIssue | null) {
    this.#run(`UPDATE feature_branches SET merge_status = ?, issue = ?, merged_at = ? WHERE discussion_id = ?`, issue ? "failed" : "merged", issue && JSON.stringify(issue), issue ? null : new Date().toISOString(), id);
  }

  /** As if nobody had asked for it yet. */
  clearMerge(id: string) {
    this.#run(`UPDATE feature_branches SET merge_status = NULL, operation_id = NULL, result = NULL, issue = NULL WHERE discussion_id = ?`, id);
  }

  /** Only one whose branch is there. */
  find(id: string): FeatureBranch | undefined {
    const [found] = this.#read(`WHERE discussion_id = ? AND is_open = 1`, id);
    return found && toView(found);
  }

  snapshot(): FeatureBranch[] {
    return this.#read(`WHERE is_open = 1 ORDER BY rowid`).map(toView);
  }

  /** What an earlier Octave was in the middle of. */
  unfinished() {
    return this.#read(`WHERE is_open = 0 OR merge_status = 'merging' ORDER BY rowid`);
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    this.#database.prepare(sql).run(...values);
  }

  #read(where: string, ...values: SQLInputValue[]): StoredFeature[] {
    return (this.#database.prepare(`${select} ${where}`).all(...values) as unknown as Row[]).map(({ isOpen, status, issue, ...row }) => ({
      ...row,
      isOpen: isOpen === 1,
      merge: status && { status, issue: issue === null ? null : (JSON.parse(issue) as FeatureIssue) },
    }));
  }
}

const toView = ({ id, repositoryId, ref, merge }: StoredFeature): FeatureBranch => ({ id, repositoryId, ref, merge });
