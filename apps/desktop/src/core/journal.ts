import { StartupError } from "@octave/core";
import { existsSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { AgentQuota, Decision } from "@octave/contracts";
import type { AgentRun, SteerableMessage } from "@octave/core";
import type { CoreSettings } from "./protocol.ts";

export type Approvals = { scope: string; commands: string[] };
export type Job = { settings: CoreSettings; run: AgentRun; approvals?: Approvals | undefined };
export type Command =
  | { type: "steer"; id: string; text: string }
  | { type: "answer"; id: string; decision: Decision }
  | { type: "auto"; auto: boolean };

export type Output =
  | { type: "approvals"; approvals: Approvals }
  | { type: "message"; message: SteerableMessage }
  | { type: "quota"; quota: AgentQuota }
  | { type: "offered"; name: string }
  | { type: "call"; name: string; input: unknown };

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
    this.db.exec("PRAGMA busy_timeout=3000");
    if (job) {
      this.db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE state(supervisor INTEGER DEFAULT 0, runner INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0,
          retry INTEGER DEFAULT 0, dispatched INTEGER DEFAULT 0, cancelled INTEGER DEFAULT 0,
          closed INTEGER DEFAULT 0, done INTEGER DEFAULT 0, job TEXT);
        CREATE TABLE commands(id INTEGER PRIMARY KEY, body TEXT, result TEXT);
        CREATE TABLE output(id INTEGER PRIMARY KEY, body TEXT, result TEXT);
        PRAGMA user_version=1`);
      this.db.prepare("INSERT INTO state(job) VALUES (?)").run(JSON.stringify(job));
    }
    if (this.db.prepare("PRAGMA user_version").get()?.["user_version"] !== 1) {
      this.db.close();
      throw new StartupError("runner-incompatible");
    }
  }

  state() {
    return this.db.prepare("SELECT supervisor, runner, attempts, retry, dispatched, cancelled, closed, done FROM state").get() as unknown as State;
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
