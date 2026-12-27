import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { developmentFolder } from "./launch.ts";

/** SQLite releases the file lock even on SIGKILL. No records or stale owner files to clean up. */
export function tryTestLock(kind: "unit" | "e2e", folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, "test-runs.db"));
  try {
    // A read starts a shared lock, so independent Electron runs can overlap.
    db.exec(kind === "unit" ? "BEGIN EXCLUSIVE" : "BEGIN; SELECT count(*) FROM sqlite_schema");
    return () => db.close();
  } catch (error) {
    db.close();
    if (error instanceof Error && "errcode" in error && error.errcode === 5) return undefined; // SQLITE_BUSY
    throw error;
  }
}

export async function acquireTestLock(kind: "unit" | "e2e") {
  const folder = developmentFolder();
  const start = performance.now();
  let release = tryTestLock(kind, folder);
  if (release) return release;
  console.error("Waiting for another Octave test run to finish…");
  while (!release) {
    await wait(250);
    release = tryTestLock(kind, folder);
  }
  console.error(`Waited ${((performance.now() - start) / 1000).toFixed(1)} s for the ${kind} test lock.`);
  return release;
}
