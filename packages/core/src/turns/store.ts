import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { ImplementationTurn, LineCounts } from "@octave/contracts";

export interface StoredTurn extends ImplementationTurn {
  implementationId: string;
  /** The folder of its refs. */
  ref: string;
  startTree: string | null;
  endTree: string | null;
}

const columns = `t.run_id AS runId, i.discussion_id AS discussionId, t.implementation_id AS implementationId, t.ref, t.number, t.title, t.state, t.start_tree AS startTree, t.end_tree AS endTree, t.files, t.added, t.removed`;
const select = `SELECT ${columns} FROM implementation_turns AS t JOIN implementations AS i ON i.id = t.implementation_id`;

/** The turns of a profile. Nobody finds a released one any more, except for the job that deletes its refs. */
export class TurnStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  add({ runId, implementationId, ref, title }: Pick<StoredTurn, "runId" | "implementationId" | "ref" | "title">) {
    this.#run(
      `INSERT INTO implementation_turns (run_id, implementation_id, ref, title, state, number)
       VALUES (?, ?, ?, ?, 'working', (SELECT ifnull(max(number), 0) + 1 FROM implementation_turns WHERE implementation_id = ? AND state <> 'released'))`,
      runId, implementationId, ref, title, implementationId,
    );
  }

  setStart(runId: string, tree: string) {
    this.#run(`UPDATE implementation_turns SET start_tree = ? WHERE run_id = ? AND state = 'working'`, tree, runId);
  }

  finish(runId: string, tree: string, { files, added, removed, paths }: LineCounts & { files: number; paths?: string[] }) {
    this.#run(`UPDATE implementation_turns SET state = 'finished', end_tree = ?, files = ?, added = ?, removed = ?, changed_paths = ? WHERE run_id = ? AND state = 'working'`, tree, files, added, removed, JSON.stringify(paths ?? []), runId);
  }

  /** Only the matching work IDs leave the index. */
  matchingFiles(query: string) {
    const rows = this.#database.prepare(`SELECT DISTINCT implementation_id AS id FROM implementation_turns
      WHERE state = 'finished' AND instr(lower(changed_paths), lower(?)) > 0`).all(query);
    return new Set(rows.map(row => row["id"]));
  }

  giveUp(runId: string) {
    this.#run(`UPDATE implementation_turns SET state = 'unavailable' WHERE run_id = ? AND state = 'working'`, runId);
  }

  find(runId: string) {
    return this.#turns(`${select} WHERE t.run_id = ? AND t.state <> 'released'`, runId)[0];
  }

  /** Whose run ended without a word about its files. */
  unfinished() {
    return this.#turns(`${select} JOIN runs AS r ON r.id = t.run_id WHERE t.state = 'working' AND r.status NOT IN ('streaming', 'waiting', 'stopping')`);
  }

  all() {
    return this.#turns(`${select} WHERE t.state <> 'released' ORDER BY t.rowid`).map(toView);
  }

  ofAll(discussionIds: readonly string[]) {
    return this.#turns(`${select} WHERE i.discussion_id IN (SELECT value FROM json_each(?)) AND t.state <> 'released' ORDER BY t.rowid`, JSON.stringify(discussionIds)).map(toView);
  }

  of(discussionId: string) {
    return this.#turns(`${select} WHERE i.discussion_id = ? AND t.state <> 'released' ORDER BY t.rowid`, discussionId).map(toView);
  }

  /** Returns how many there were. */
  release(implementationId: string) {
    return this.#run(`UPDATE implementation_turns SET state = 'released' WHERE implementation_id = ? AND state <> 'released'`, implementationId);
  }

  /** Also by an earlier Octave that ended before their refs were gone. */
  released() {
    return Map.groupBy(this.#turns(`${select} WHERE t.state = 'released'`), ({ implementationId }) => implementationId);
  }

  remove(runIds: readonly string[]) {
    this.#run(`DELETE FROM implementation_turns WHERE state = 'released' AND run_id IN (SELECT value FROM json_each(?))`, JSON.stringify(runIds));
  }

  /** The viewed versions of each path. */
  viewed(runId: string) {
    const rows = this.#database.prepare(`SELECT path, version FROM viewed_turn_files WHERE run_id = ?`).all(runId) as { path: string; version: string }[];
    return new Map([...Map.groupBy(rows, ({ path }) => path)].map(([path, versions]) => [path, new Set(versions.map(({ version }) => version))]));
  }

  setViewed(runId: string, path: string, version: string, isViewed: boolean) {
    if (isViewed) this.#run(`INSERT INTO viewed_turn_files (run_id, path, version) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`, runId, path, version);
    else this.#run(`DELETE FROM viewed_turn_files WHERE run_id = ? AND path = ?`, runId, path);
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    return Number(this.#database.prepare(sql).run(...values).changes);
  }

  #turns(sql: string, ...values: SQLInputValue[]) {
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row })) as unknown as StoredTurn[];
  }
}

/** Without the names of Git, which no window needs. */
const toView = ({ runId, discussionId, number, title, state, files, added, removed }: StoredTurn): ImplementationTurn => ({ runId, discussionId, number, title, state, files, added, removed });
