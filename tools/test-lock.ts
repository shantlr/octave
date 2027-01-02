import { accessSync, constants, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { developmentFolder } from "./launch.ts";

/** The sandbox of an agent on a runner keeps the home folder closed. Its tests then have a queue of their own, which nobody else sees. */
export function queueFolder(usual = developmentFolder(), own = join(tmpdir(), "octave-tests"), platform = process.platform) {
  if (platform === "darwin") return usual;
  try {
    mkdirSync(usual, { recursive: true, mode: 0o700 });
    accessSync(usual, constants.W_OK);
    return usual;
  } catch {
    return own;
  }
}

/** SQLite releases the file lock even on SIGKILL. The databases contain no data. */
export function tryTestLock(kind: "unit" | "e2e", folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return tryLock(join(folder, "test-runs.db"), kind);
}

/** `unit` needs the lock for itself, and any number of `e2e` can share it. */
export function tryLock(path: string, kind: "unit" | "e2e") {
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

/** A lock that nobody refers to would be collected, and opened by that. */
const held = new Set<() => void>();

/** Shares a lock until it is given back or the process ends. SQLite lets go of it even when the process is killed. */
export function holdLock(path: string) {
  // Another run that asks whether it is in use is in the way for a moment.
  for (let count = 0; count < 40; count += 1) {
    const close = tryLock(path, "e2e");
    if (close) {
      held.add(close);
      return () => {
        held.delete(close);
        close();
      };
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  return undefined;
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

// An Electron scenario can launch multiple apps, each with its own renderer.
export function electronCapacity(cpus = availableParallelism(), bytes = totalmem()) {
  return Math.max(1, Math.min(Math.floor(cpus / 3), Math.floor(bytes / (4 * 1024 ** 3))));
}

export function electronWorkers(requested?: string, capacity = electronCapacity()) {
  if (requested !== undefined && !/^[1-9]\d*$/.test(requested)) throw new Error("--workers needs a positive integer");
  return Math.min(6, capacity, Number(requested ?? 6));
}

export function acquireElectronSlot(folder = queueFolder(), capacity = electronCapacity()) {
  // Keep this queue independent. A full suite may already be waiting for
  // the parent Electron run to finish and must never block its workers.
  const queue = join(folder, "electron-slots");
  return acquireQueued(queue, () => {
    for (let i = 0; i < capacity; i++) {
      const release = tryLock(join(queue, `slot-${i}.db`), "unit");
      if (release) return release;
    }
    return undefined;
  });
}

async function acquireQueued(queue: string, attempt: () => (() => void) | undefined, onWait?: () => void) {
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
      if (ticket === number) return attempt();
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
    if (!release) onWait?.();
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
  return release;
}

export async function acquireTestLock(kind: "unit" | "e2e", folder = queueFolder()) {
  const start = performance.now();
  const release = await acquireQueued(
    join(folder, "test-queue"),
    () => tryTestLock(kind, folder),
    () => console.error("Waiting for another Octave test run to finish…"),
  );
  const began = performance.now();
  console.error(`[tests] ${kind} queued ${Math.round(began - start)} ms`);
  return () => {
    release();
    console.error(`[tests] ${kind} ran ${Math.round(performance.now() - began)} ms`);
  };
}
