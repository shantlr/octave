import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface Allowance {
  attemptsPerDay: number;
  tokensPerDay: number;
}

export const defaultAllowance: Allowance = { attemptsPerDay: 30, tokensPerDay: 1_500_000 };

export interface Outcome {
  end: string;
  elapsedMs: number;
  /** Null when the backend did not say. It then counts as `tokenLimit`. */
  tokens: number | null;
  costUsd: number | null;
}

/** One per person, outside every checkout and profile, so all worktrees share it. */
export const sharedLedger = join(process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : join(homedir(), ".local", "share"), "Octave Development", "live-usage.db");

/** Counts live test runs before they start, so a crash cannot give one back. */
export class Ledger {
  readonly #database: DatabaseSync;
  readonly #allowance: Allowance;

  constructor(path: string, allowance = defaultAllowance) {
    this.#allowance = allowance;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#database = new DatabaseSync(path, { timeout: 5000 });
    this.#database.exec(`CREATE TABLE IF NOT EXISTS attempts (
      id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL, backend TEXT NOT NULL, purpose TEXT NOT NULL, pid INTEGER NOT NULL,
      token_limit INTEGER NOT NULL, end TEXT, elapsed_ms INTEGER, tokens INTEGER, cost_usd REAL
    ) STRICT`);
  }

  /** Throws when nothing may start now. */
  reserve(backend: string, purpose: string, tokenLimit: number) {
    return this.reserveTogether([backend], purpose, tokenLimit)[0]!;
  }

  /** For agents that work at the same time on purpose. Each one counts, and either all may start or none. */
  reserveTogether(backends: string[], purpose: string, tokenLimit: number) {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const running = this.#database.prepare("SELECT pid FROM attempts WHERE end IS NULL").all() as { pid: number }[];
      if (running.some(({ pid }) => isAlive(pid))) throw new Error("Another live test is running");
      const { attempts, tokens } = this.today();
      if (attempts + backends.length > this.#allowance.attemptsPerDay) throw new Error(`The allowance of ${this.#allowance.attemptsPerDay} live tests a day is used up`);
      if (tokens + backends.length * tokenLimit > this.#allowance.tokensPerDay) throw new Error(`This could go beyond the allowance of ${this.#allowance.tokensPerDay} tokens a day`);
      const insert = this.#database.prepare("INSERT INTO attempts (started_at, backend, purpose, pid, token_limit) VALUES (?, ?, ?, ?, ?)");
      const ids = backends.map((backend) => Number(insert.run(Date.now(), backend, purpose, process.pid, tokenLimit).lastInsertRowid));
      this.#database.exec("COMMIT");
      return ids;
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  finish(id: number, { end, elapsedMs, tokens, costUsd }: Outcome) {
    this.#database.prepare("UPDATE attempts SET end = ?, elapsed_ms = ?, tokens = ?, cost_usd = ? WHERE id = ?").run(end, elapsedMs, tokens, costUsd, id);
  }

  /** The last 24 hours. An unknown use counts as the most it could have been. */
  today() {
    return { ...this.#database.prepare("SELECT count(*) AS attempts, coalesce(sum(coalesce(tokens, token_limit)), 0) AS tokens FROM attempts WHERE started_at > ?").get(Date.now() - 86_400_000) } as { attempts: number; tokens: number };
  }

  close() {
    this.#database.close();
  }
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
