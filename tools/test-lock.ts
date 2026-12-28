import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { developmentFolder } from "./launch.ts";

/** SQLite releases the file lock even on SIGKILL. The databases contain no data. */
export function tryTestLock(kind: "unit" | "e2e", folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return tryLock(join(folder, "test-runs.db"), kind);
}

function tryLock(path: string, kind: "unit" | "e2e") {
  const db = new DatabaseSync(path);
  try {
    // A read starts a shared lock, so independent Electron runs can overlap.
    db.exec(kind === "unit" ? "PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE" : "BEGIN; SELECT count(*) FROM sqlite_schema");
    return () => { if (db.isOpen) db.close(); };
  } catch (error) {
    db.close();
    if (error instanceof Error && "errcode" in error && error.errcode === 5) return undefined; // SQLITE_BUSY
    throw error;
  }
}

// Serialize only ticket allocation and admission. Keep the original run lock
// for compatibility with checkouts that haven't picked up the queue yet.
function inQueue<T>(folder: string, work: () => T) {
  const gate = new DatabaseSync(join(folder, "gate.db"));
  try {
    gate.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE");
    return work();
  } finally {
    gate.close();
  }
}

export async function acquireTestLock(kind: "unit" | "e2e", folder = developmentFolder()) {
  const start = performance.now();
  const queue = join(folder, "test-queue");
  mkdirSync(queue, { recursive: true, mode: 0o700 });
  const tickets = () => readdirSync(queue).filter((name) => /^\d+$/.test(name)).map(Number).sort((a, b) => a - b);
  const { number, close } = inQueue(queue, () => {
    const number = (tickets().at(-1) ?? 0) + 1;
    const close = tryLock(join(queue, String(number)), "unit");
    if (!close) throw new Error("Could not reserve a test queue ticket");
    return { number, close };
  });

  // An unlocked ticket belongs to a process that exited while waiting.
  // Only the head can attempt the run lock, so a stream of readers cannot
  // pass a writer. Once admitted, readers can still run together.
  function admit() {
    for (const ticket of tickets()) {
      if (ticket === number) return tryTestLock(kind, folder);
      const path = join(queue, String(ticket));
      const stale = tryLock(path, "unit");
      if (!stale) return undefined;
      stale();
      unlinkSync(path);
    }
    throw new Error("Lost test queue ticket");
  }

  let release: (() => void) | undefined;
  try {
    release = inQueue(queue, admit);
    if (!release) console.error("Waiting for another Octave test run to finish…");
    while (!release) {
      await wait(100);
      release = inQueue(queue, admit);
    }
    inQueue(queue, () => {
      close();
      unlinkSync(join(queue, String(number)));
    });
  } catch (error) {
    release?.();
    // If the gate itself failed, leave an unlocked ticket for the next waiter.
    close();
    throw error;
  }
  const began = performance.now();
  console.error(`[tests] ${kind} queued ${Math.round(began - start)} ms`);
  return () => {
    release();
    console.error(`[tests] ${kind} ran ${Math.round(performance.now() - began)} ms`);
  };
}
