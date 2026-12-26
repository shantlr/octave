import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { transaction } from "../../migrations.ts";

/** The memory tables share the connection of the core's store, so a change of both is one transaction. */
export class Sql {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  run(sql: string, ...values: SQLInputValue[]) {
    return Number(this.#database.prepare(sql).run(...values).changes);
  }

  get<Row>(sql: string, ...values: SQLInputValue[]) {
    return this.all<Row>(sql, ...values)[0];
  }

  all<Row>(sql: string, ...values: SQLInputValue[]) {
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row })) as Row[];
  }

  /** All or nothing, also as a part of a larger change. */
  atomic<Result>(work: () => Result): Result {
    if (!this.#database.isTransaction) return transaction(this.#database, work);
    this.#database.exec("SAVEPOINT memory");
    try {
      const result = work();
      this.#database.exec("RELEASE memory");
      return result;
    } catch (error) {
      this.#database.exec("ROLLBACK TO memory; RELEASE memory");
      throw error;
    }
  }

  /** The next place in the count that messages and edits share. */
  tick() {
    return this.get<{ position: number }>(`UPDATE memory_clock SET position = position + 1 RETURNING position`)!.position;
  }

  now() {
    return this.get<{ position: number }>(`SELECT position FROM memory_clock`)!.position;
  }
}
