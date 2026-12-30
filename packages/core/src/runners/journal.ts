import type { DatabaseSync } from "node:sqlite";
import type { CommandRunner, Launch, Status } from "./command.ts";

interface RecordRow extends Launch {
  runner: string;
  state: Status["state"] | null;
  stopping: number;
  cursor: number;
}

/** Core-owned outbox. Only a confirmed missing launch permits sending its command again. */
export class CommandJournal {
  readonly #db: DatabaseSync;
  readonly #resolve: (runner: string) => CommandRunner;
  readonly #pending = new Map<string, Promise<void>>();
  readonly #offline = new Set<string>();

  constructor(db: DatabaseSync, resolve: (runner: string) => CommandRunner) {
    this.#db = db;
    this.#resolve = resolve;
    db.exec(`
      CREATE TABLE IF NOT EXISTS runner_sessions(session TEXT PRIMARY KEY, runner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runner_commands(
        id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES runner_sessions(session),
        command TEXT NOT NULL, state TEXT, stopping INTEGER DEFAULT 0, cursor INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS runner_events(
        id TEXT, sequence INTEGER, text TEXT, PRIMARY KEY(id, sequence)
      );
    `);
  }

  enqueue(runner: string, request: Launch) {
    const { id, session, command } = request;
    this.#db.prepare("INSERT OR IGNORE INTO runner_sessions VALUES(?,?)").run(session, runner);
    this.#db.prepare("INSERT OR IGNORE INTO runner_commands(id,session,command) VALUES(?,?,?)").run(id, session, command);
    const previous = this.#read(id);
    if (previous.session !== session || previous.command !== command) throw new Error("Launch ID already in use");
    return this.refresh(id);
  }

  cancel(id: string) {
    this.#db.prepare("UPDATE runner_commands SET stopping=1 WHERE id=? AND (state IS NULL OR state='running')").run(id);
    return this.refresh(id);
  }

  #read(id: string) {
    const row = this.#db.prepare("SELECT * FROM runner_commands JOIN runner_sessions USING(session) WHERE id=?").get(id);
    if (!row) throw new Error("Unknown launch");
    return row as unknown as RecordRow;
  }

  status(id: string, after = 0) {
    const { runner, state, stopping } = this.#read(id);
    const events = this.#db.prepare("SELECT sequence,text FROM runner_events WHERE id=? AND sequence>? ORDER BY sequence").all(id, after);
    return { runner, state, stopping: !!stopping, offline: this.#offline.has(id), events };
  }

  recover() {
    const rows = this.#db.prepare("SELECT id FROM runner_commands WHERE state IS NULL OR state='running'").all();
    return Promise.allSettled(rows.map(({ id }) => this.refresh(String(id))));
  }

  refresh(id: string): Promise<void> {
    const previous = this.#pending.get(id);
    if (previous) return previous.then(() => this.refresh(id), () => this.refresh(id));
    const operation = this.#sync(id).finally(() => this.#pending.delete(id));
    this.#pending.set(id, operation);
    return operation;
  }

  async #sync(id: string) {
    const { runner, command, session, state, cursor } = this.#read(id);
    if (state && state !== "running") return;
    let result: Status;
    try {
      const host = this.#resolve(runner);
      let remote = await host.status(id, cursor);
      if (this.#read(id).stopping) {
        await host.cancel(id);
        remote = await host.status(id, cursor);
      } else if (!remote && state === null) {
        await host.start({ id, session, command });
        remote = await host.status(id, cursor);
      }
      if (!remote) throw new Error("Runner lost a known launch");
      result = remote;
      this.#offline.delete(id);
    } catch (error) {
      this.#offline.add(id);
      throw error;
    }
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      let next = cursor;
      const append = this.#db.prepare("INSERT INTO runner_events VALUES(?,?,?)");
      for (const event of result.events) {
        if (event.sequence !== ++next) throw new Error("Missing runner event");
        append.run(id, next, event.text);
      }
      this.#db.prepare("UPDATE runner_commands SET state=?,cursor=?,stopping=CASE WHEN ?='running' THEN stopping ELSE 0 END WHERE id=?")
        .run(result.state, next, result.state, id);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
}
