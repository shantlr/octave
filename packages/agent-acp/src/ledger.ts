import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RunUsage } from "@octave/contracts";

export interface Allowance {
  tokensPerDay: number;
}

export const defaultAllowance: Allowance = { tokensPerDay: 20_000_000 };

export interface Outcome {
  end: string;
  elapsedMs: number;
  /** Everything the test used, as the agent reported it. Null when any part of it is not known: it then counts as `tokenLimit`. */
  tokens: number | null;
  costUsd: number | null;
}

/** One per person, outside every checkout and profile, so all worktrees share it. */
export const sharedLedger = join(process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : join(homedir(), ".local", "share"), "Octave Development", "live-usage.db");

/** What these runs used together. Null as soon as one of them has no report, or one that leaves something out, because a sum without it would be too low. */
export function reportedTokens(usages: readonly (RunUsage | null | undefined)[]) {
  const isWhole = (usage: RunUsage | null | undefined) => usage != null && usage.totalTokens !== null && usage.leftOut === null && (usage.models ?? []).every(({ totalTokens }) => totalTokens !== null);
  return usages.length > 0 && usages.every(isWhole) ? usages.reduce((sum, usage) => sum + usage!.totalTokens!, 0) : null;
}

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
      const { tokens } = this.today();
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

  /** Says so when the use is not known. No answer of an agent is free, so a report of nothing is no report. */
  finish(id: number, { end, elapsedMs, tokens: reported, costUsd }: Outcome) {
    const tokens = reported !== null && Number.isSafeInteger(reported) && reported > 0 ? reported : null;
    this.#database.prepare("UPDATE attempts SET end = ?, elapsed_ms = ?, tokens = ?, cost_usd = ? WHERE id = ?").run(end, elapsedMs, tokens, costUsd, id);
    return { isReported: tokens !== null };
  }

  /** The last 24 hours. An unknown use counts as the limit of its test. `assumedTokens` is that part of `tokens`, and comes from `unreported` tests. */
  today() {
    const sums = "count(*) AS attempts, coalesce(sum(coalesce(tokens, token_limit)), 0) AS tokens, coalesce(sum(tokens IS NULL), 0) AS unreported, coalesce(sum(CASE WHEN tokens IS NULL THEN token_limit END), 0) AS assumedTokens";
    return { ...this.#database.prepare(`SELECT ${sums} FROM attempts WHERE started_at > ?`).get(Date.now() - 86_400_000) } as Record<"attempts" | "tokens" | "unreported" | "assumedTokens", number>;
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
