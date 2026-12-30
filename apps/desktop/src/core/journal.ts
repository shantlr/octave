import { StartupError } from "@octave/core";
import { existsSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { AgentQuota, Decision } from "@octave/contracts";
import type { AgentRun, SteerableMessage } from "@octave/core";
import type { CoreSettings } from "./protocol.ts";

type Unnumbered<Message> = Message extends { sequence: number } ? Omit<Message, "sequence"> : never;
export type Approvals = { scope: string; commands: string[] };
export type Job = { settings: CoreSettings; run: AgentRun; approvals?: Approvals | undefined };
export type Command =
  | { type: "steer"; id: string; text: string }
  | { type: "answer"; id: string; decision: Decision }
  | { type: "auto"; auto: boolean };

export type Output =
  | { type: "approvals"; approvals: Approvals }
  | { type: "message"; message: SteerableMessage }
  /**
   * The worker ended before the work did. `isUnsent` when the prompt never left Octave. `account` when the agent did not
   * confirm its account in time, although its provider can be reached. `at` in milliseconds.
   */
  | { type: "lost"; how: "ended" | "exited" | "account"; at?: number; isUnsent?: true }
  /** Written before the answer goes to the agent, so nobody takes a tool that may have run for one that still waited. */
  | { type: "answered"; requestId: string }
  /** What the next worker goes on with. */
  | { type: "continues"; session: string; done: string[]; cutOff: string[] }
  /** The message has just left for the agent. Missing in the journal of an older version. */
  | { type: "sent" }
  | { type: "quota"; quota: AgentQuota }
  | { type: "offered"; name: string }
  | { type: "call"; name: string; input: unknown };

/** How the work goes on when a worker ended early. It is missing in the journal of an older version, which is only read then. */
export interface Recovery {
  /** Workers that went on with the work of another one. */
  round: number;
  /** Of those, how many followed a worker that ended without an outage. */
  exits: number;
  /** Rounds in a row that lasted only a moment. */
  brief: number;
  /** The first output of this round comes after this one. */
  mark: number;
  /** Attempts that belong to earlier rounds. */
  base: number;
  /** The last command that a worker has taken. It may have reached the agent. */
  taken: number;
  /** When the last worker took over, in milliseconds. */
  started: number;
  /** The leader of the process group of the last agent. */
  provider: number;
  /** Octave was told that there is no connection. */
  offline: number;
}

export interface State {
  supervisor: number;
  runner: number;
  attempts: number;
  retry: number;
  dispatched: number;
  cancelled: number;
  closed: number;
  done: number;
}

export function alive(pid: number) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Process IDs can be reused during a restart. SQLite releases the lock even on SIGKILL. */
export function acquireLease(path: string, timeout = 1000) {
  const lease = new DatabaseSync(path);
  try {
    lease.exec(`PRAGMA busy_timeout=${timeout}; BEGIN IMMEDIATE`);
    return lease;
  } catch (error) {
    lease.close();
    if (error instanceof Error && "errcode" in error && error.errcode === 5) return;
    throw error;
  }
}

export function leaseHeld(path: string) {
  if (!existsSync(path)) return false;
  const lease = acquireLease(path, 0);
  lease?.close();
  return !lease;
}

export function removeJournal(path: string) {
  for (const suffix of [".lease", ".worker", "-wal", "-shm", ""]) {
    try { unlinkSync(path + suffix); } catch { /* Retry cleanup on next startup. */ }
  }
}

/** Private to one connection. Only the core ever opens the workspace database. */
export class Journal {
  readonly db: DatabaseSync;

  constructor(path: string, job?: Job) {
    this.db = new DatabaseSync(path);
    try {
      this.#prepare(job);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  #prepare(job: Job | undefined) {
    this.db.exec("PRAGMA busy_timeout=3000");
    if (job) {
      this.db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE state(supervisor INTEGER DEFAULT 0, runner INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0,
          retry INTEGER DEFAULT 0, dispatched INTEGER DEFAULT 0, cancelled INTEGER DEFAULT 0,
          closed INTEGER DEFAULT 0, done INTEGER DEFAULT 0, job TEXT);
        CREATE TABLE commands(id INTEGER PRIMARY KEY, body TEXT, result TEXT);
        CREATE TABLE output(id INTEGER PRIMARY KEY, body TEXT, result TEXT);
        CREATE TABLE recovery(round INTEGER DEFAULT 0, exits INTEGER DEFAULT 0, brief INTEGER DEFAULT 0, mark INTEGER DEFAULT 0,
          base INTEGER DEFAULT 0, taken INTEGER DEFAULT 0, started INTEGER DEFAULT 0, provider INTEGER DEFAULT 0, offline INTEGER DEFAULT 0);
        INSERT INTO recovery DEFAULT VALUES;
        PRAGMA user_version=1`);
      this.db.prepare("INSERT INTO state(job) VALUES (?)").run(JSON.stringify(job));
    }
    if (this.db.prepare("PRAGMA user_version").get()?.["user_version"] !== 1) throw new StartupError("runner-incompatible");
  }

  state() {
    return this.db.prepare("SELECT supervisor, runner, attempts, retry, dispatched, cancelled, closed, done FROM state").get() as unknown as State;
  }

  /** Undefined for a journal from before there was any recovery. */
  recovery() {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'recovery'").get()) return undefined;
    return this.db.prepare("SELECT * FROM recovery").get() as unknown as Recovery;
  }

  setRecovery(change: Partial<Recovery>) {
    const names = Object.keys(change);
    this.db.prepare(`UPDATE recovery SET ${names.map((name) => `${name}=?`).join(", ")}`).run(...(Object.values(change) as number[]));
  }

  /** The number of the last message, over all workers. */
  sequence() {
    return Number(this.db.prepare("SELECT coalesce(max(json_extract(body, '$.message.sequence')), 0) AS last FROM output").get()!["last"]);
  }

  /** Only while no worker sends anything. */
  tell(message: Unnumbered<SteerableMessage>) {
    this.send("output", { type: "message", message: { ...message, sequence: this.sequence() + 1 } as SteerableMessage });
  }

  lastOutput() {
    return Number(this.db.prepare("SELECT coalesce(max(id), 0) AS last FROM output").get()!["last"]);
  }

  outputs(after = 0) {
    return this.db.prepare("SELECT body FROM output WHERE id > ? ORDER BY id").all(after).map((row) => JSON.parse(String(row["body"])) as Output);
  }

  job(): Job {
    return JSON.parse(String(this.db.prepare("SELECT job FROM state").get()!["job"]));
  }

  send(table: "commands" | "output", body: Command | Output) {
    return Number(this.db.prepare(`INSERT INTO ${table}(body) VALUES (?)`).run(JSON.stringify(body)).lastInsertRowid);
  }

  read<T extends "commands" | "output">(table: T, after: number) {
    return this.db.prepare(`SELECT * FROM ${table} WHERE id > ? ORDER BY id LIMIT 256`).all(after).map(row => ({
      id: Number(row["id"]), body: JSON.parse(String(row["body"])) as T extends "commands" ? Command : Output, result: row["result"],
    }));
  }
}
