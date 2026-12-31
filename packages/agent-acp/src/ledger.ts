import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import type { RunUsage } from "@octave/contracts";

export interface Allowance {
  tokensPerDay: number;
}

export const defaultAllowance: Allowance = { tokensPerDay: 50_000_000 };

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

/** Tests at the same time, in all worktrees together. Only the person changes it, like the allowance. */
export const maxTests = 3;
/** No message of a test takes this long. After it, a test that hangs or a process that got the ID of a dead one no longer counts as running. */
const longest = 60 * 60_000;
const patience = 20 * 60_000;

/** When this process only waited for its turn, before its first agent. What happens to the Mac then does not matter to the test. */
export const waits: { from: number; to: number }[] = [];
let hasStarted = false;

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

  /** Waits for its turn. Throws when the allowance is used up. */
  async reserve(backend: string, purpose: string, tokenLimit: number) {
    return (await this.reserveTogether([backend], purpose, tokenLimit))[0]!;
  }

  /** For agents that work at the same time on purpose. Each one counts, and either all may start or none. */
  async reserveTogether(backends: string[], purpose: string, tokenLimit: number) {
    const from = Date.now();
    try {
      for (let isFirst = true; ; isFirst = false) {
        const ids = this.tryReserve(backends, purpose, tokenLimit);
        if (ids) return ids;
        if (Date.now() > from + patience) throw new Error("Other live tests are still running after 20 minutes");
        if (isFirst) console.error("Waiting for other live tests…");
        await wait(500 + Math.random() * 500);
      }
    } finally {
      // Later, an agent of this test can be at work meanwhile.
      if (!hasStarted) waits.push({ from, to: Date.now() });
      hasStarted = true;
    }
  }

  /** Undefined while other tests have all places, or the tokens that this one needs. They can give those back when they end. */
  tryReserve(backends: string[], purpose: string, tokenLimit: number) {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const open = this.#database.prepare("SELECT pid, token_limit AS tokenLimit FROM attempts WHERE end IS NULL AND started_at > ?").all(Date.now() - longest) as { pid: number; tokenLimit: number }[];
      const running = open.filter(({ pid }) => pid !== process.pid && isAlive(pid));
      // The tests that run count with their whole limit, so together they stay below the allowance as well.
      const wanted = this.today().tokens + backends.length * tokenLimit;
      const lent = running.reduce((sum, test) => sum + test.tokenLimit, 0);
      if (wanted - lent > this.#allowance.tokensPerDay) throw new Error(`This could go beyond the allowance of ${this.#allowance.tokensPerDay} tokens a day`);
      if (new Set(running.map(({ pid }) => pid)).size >= maxTests || wanted > this.#allowance.tokensPerDay) {
        this.#database.exec("ROLLBACK");
        return undefined;
      }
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
