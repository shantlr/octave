import { StartupError } from "@octave/core";
import { existsSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Decision, UndeliveredAttachment } from "@octave/contracts";
import { transaction, type AgentRun, type Approvals, type RunCommand as Command, type RunOutput as Output, type SteerableMessage } from "@octave/core";
import type { RunSettings } from "./settings.ts";

type Unnumbered<Message> = Message extends { sequence: number } ? Omit<Message, "sequence"> : never;
export type Job = { settings: RunSettings; run: AgentRun; approvals?: Approvals | undefined };
export type { Approvals, RunCommand as Command, RunOutput as Output } from "@octave/core";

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

/** So many outputs or commands are read at once. */
export const pageSize = 256;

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

  /**
   * Takes each message once, however often it is given. One that comes after the end of the work comes back at once, because
   * nobody looks for messages any more.
   */
  steer(id: string, text: string) {
    this.#give({ type: "steer", id, text });
  }

  /** For a message that Octave never sent. One that arrived after all keeps its own verdict. */
  giveBack(id: string, undelivered?: UndeliveredAttachment) {
    this.#give({ type: "return", id, ...(undelivered && { undelivered }) });
  }

  #give(command: Extract<Command, { type: "steer" | "return" }>) {
    transaction(this.db, () => {
      if (this.#has("commands", "$.id", command.id, "'steer', 'return'") || this.#has("output", "$.message.submissionId", command.id)) return;
      if (this.state().done) this.tell(returned(command));
      else this.send("commands", command);
    });
  }

  answer(id: string, decision: Decision) {
    if (!this.#has("commands", "$.id", id, "'answer'")) this.send("commands", { type: "answer", id, decision });
  }

  cancel() {
    this.db.exec("UPDATE state SET cancelled=1");
  }

  close() {
    this.db.exec("UPDATE state SET closed=1");
  }

  #has(table: "commands" | "output", path: string, value: string, types?: string) {
    return this.db.prepare(`SELECT 1 FROM ${table} WHERE json_extract(body, ?) = ?${types ? ` AND json_extract(body, '$.type') IN (${types})` : ""}`).get(path, value) !== undefined;
  }

  /** Says of each message without a verdict what is known about it. Only while no worker sends anything. */
  settleSteers(taken: number, onlyTaken = false) {
    const messages = this.outputs().flatMap((output) => (output.type === "message" ? [output.message] : []));
    const isKnown = (id: string) => messages.some((message) => "submissionId" in message && message.submissionId === id);
    for (const { id, body } of this.#all("commands")) {
      if ((body.type !== "steer" && body.type !== "return") || isKnown(body.id) || (onlyTaken && id > taken)) continue;
      this.tell(id > taken || body.type === "return" ? returned(body) : { type: "steer-uncertain", submissionId: body.id });
    }
  }

  /** Nobody can answer these any more. */
  expireRequests() {
    const messages = this.outputs().flatMap((output) => (output.type === "message" ? [output.message] : []));
    const isKnown = (requestId: string) => messages.some((message) => message.type === "request-expired" && message.requestId === requestId);
    for (const message of messages) if (message.type === "permission" && !isKnown(message.requestId)) this.tell({ type: "request-expired", requestId: message.requestId });
  }

  /** The agent is gone for good, and nobody goes on with its work. Whatever was open is settled, so Octave can show it. */
  interrupt() {
    transaction(this.db, () => {
      if (this.state().done) return;
      this.expireRequests();
      this.settleSteers(this.recovery()?.taken ?? 0);
      this.send("output", { type: "message", message: { type: "disconnected" } });
      this.db.exec("UPDATE state SET done=1");
    });
  }

  *#all<T extends "commands" | "output">(table: T) {
    for (let rows = this.read(table, 0); rows.length; rows = this.read(table, rows.at(-1)!.id)) yield* rows;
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

  /** How the agent works now, when the person changed it during the run. */
  latestMode(): boolean | undefined {
    const mode = this.db.prepare("SELECT body FROM commands WHERE result='true' AND json_extract(body, '$.type')='auto' ORDER BY id DESC LIMIT 1").get();
    return mode && JSON.parse(String(mode["body"])).auto;
  }

  send(table: "commands" | "output", body: Command | Output) {
    return Number(this.db.prepare(`INSERT INTO ${table}(body) VALUES (?)`).run(JSON.stringify(body)).lastInsertRowid);
  }

  read<T extends "commands" | "output">(table: T, after: number) {
    return this.db.prepare(`SELECT * FROM ${table} WHERE id > ? ORDER BY id LIMIT ${pageSize}`).all(after).map(row => ({
      id: Number(row["id"]), body: JSON.parse(String(row["body"])) as T extends "commands" ? Command : Output, result: row["result"],
    }));
  }
}

export function returned({ id, ...command }: Extract<Command, { type: "steer" | "return" }>) {
  return { type: "steer-returned" as const, submissionId: id, ...("undelivered" in command && { undelivered: command.undelivered }) };
}
