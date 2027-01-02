import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createOwned, keepEvidence, recordFile, recordLock, removeRecord, removeRun, saveRecord, type Outcome, type RunRecord } from "./run-folders.ts";
import { holdLock } from "./test-lock.ts";

/**
 * Makes the private folders of one run, and removes them when it ends. It is a program of its own in a session of its own, so it
 * also does that when the run was killed. It takes a bounded number of looks and never outlives them.
 */

/** What is told to the helper. It never gets a path, so it can only remove what it made or what the run listed. */
export type ToHelper = { type: "started" | "ended"; pid: number } | { type: "remove" };
export type FromHelper = { type: "ready"; root: string; temporary: string; short: string; file: string } | { type: "failed"; message: string } | { type: "finished"; outcome: Outcome };

/** A process that belongs to the run connects within 5 seconds, or ends by itself. */
const grace = 5500;

/**
 * Chromium on Linux puts a socket into `TMPDIR`, and its path has at most 107 bytes. An agent on a runner has a long one. Its `/tmp`
 * belongs to its session alone as well. macOS has the second folder for these sockets.
 */
const usualFolder = tmpdir();
const parent = process.platform !== "darwin" && Buffer.byteLength(usualFolder) > 40 ? "/tmp" : usualFolder;

if (!process.send) throw new Error("Expected an IPC channel");
const [records, looks] = JSON.parse(process.argv[2]!) as [records: string, looks: number[]];
// The terminal of a killed run can be gone as well.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
const send = (message: FromHelper) => void (process.connected && process.send!(message, () => {}));

const record: RunRecord = { token: randomUUID(), startedAt: new Date().toISOString(), folders: [] };
const file = recordFile(records, record.token);
const save = () => saveRecord(file, record);
const started = new Set<number>();
let isFinishing = false;

try {
  mkdirSync(records, { recursive: true });
  // Another run that looks for what was left behind leaves this one alone for as long.
  if (!holdLock(recordLock(file))) throw new Error("The record of the run is locked");
  const add = (place: string) => {
    const folder = createOwned(place, "octave-run-", record.token);
    record.folders.push(folder);
    save();
    return folder.path;
  };
  const root = add(parent);
  const temporary = join(root, "tmp");
  mkdirSync(temporary);
  // The path of a socket has at most 103 bytes, and the temporary folder of macOS alone can take half of it.
  send({ type: "ready", root, temporary, short: add("/tmp"), file });
  process.on("message", (message: ToHelper) => {
    if (message.type === "started") started.add(message.pid);
    else if (message.type === "ended") started.delete(message.pid);
    else void finish(true);
  });
  process.once("disconnect", () => void finish(false));
  // The run can have ended before anybody listened.
  if (!process.connected) void finish(false);
} catch (error) {
  const outcome = removeRun(record, save, { isWatched: true });
  if (outcome.state === "removed") removeRecord(file);
  send({ type: "failed", message: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}

async function finish(isWatched: boolean) {
  if (isFinishing) return;
  isFinishing = true;
  if (!isWatched) await wait(grace);
  let outcome!: Outcome;
  for (const pause of looks) {
    await wait(pause);
    // Only a reason to wait. Nothing is ended by its number, which another program can have by now.
    const alive = [...started].filter(isRunning);
    outcome = alive.length > 0 ? { state: "busy", note: `A program of the run may still be working: ${alive.join(", ")}` } : removeRun(record, save, { isWatched });
    if (outcome.state !== "busy") break;
  }
  if (outcome.state === "removed") removeRecord(file);
  else {
    record.note = outcome.note;
    save();
    if (outcome.state === "kept") keepEvidence(record.folders[0]!.path, outcome.note);
    else {
      keepEvidence(record.folders[0]!.path, "its cleanup is incomplete");
      process.exitCode = 1;
    }
    // A run that is still there says it itself.
    if (!process.connected) console.error(`[tests] Temporary files of this run are still there. ${outcome.note}. \`pnpm test:leftovers\` looks at them again. Record: ${file}`);
  }
  send({ type: "finished", outcome });
  if (process.connected) process.disconnect();
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
