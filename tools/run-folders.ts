import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isInside } from "../packages/core/src/worktrees/paths.ts";
import { decodeLsofPath } from "../packages/core/src/worktrees/processes.ts";

/** The private folder of the run that a process belongs to. */
export const runFolderVariable = "OCTAVE_TEST_FOLDER";

/** In each folder of a run, with the secret of that run. It goes last, so an interrupted deletion can go on. */
const markerName = ".octave-run";
/** What the run has in other places, and what a fixture wants to be looked at. Both are in the folder of the run. */
const outsideName = ".octave-outside.jsonl";
const keptName = ".octave-kept.jsonl";
const own: readonly string[] = [markerName, outsideName, keptName];

/** The device and the number of a folder say that it is still the same one. A path and a name do not. */
export interface OwnedFolder {
  path: string;
  dev: string;
  ino: string;
}

interface Evidence {
  path: string;
  reason: string;
}

/** Enough to go on with the cleanup when everything that belonged to the run is gone. */
export interface RunRecord {
  token: string;
  startedAt: string;
  folders: OwnedFolder[];
  /** What a fixture wants to be looked at. */
  kept?: Evidence[];
  /** Why something is still there. */
  note?: string;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function identify(path: string): OwnedFolder {
  const { dev, ino } = lstatSync(path, { bigint: true });
  return { path, dev: String(dev), ino: String(ino) };
}

export function createOwned(parent: string, prefix: string, token: string): OwnedFolder {
  const path = realpathSync(mkdtempSync(join(parent, prefix)));
  try {
    const folder = identify(path);
    writeFileSync(join(path, markerName), token, { mode: 0o600 });
    return folder;
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
}

/**
 * A new folder for something that cannot be in the private folder of the run, such as a socket with a short path. The run
 * removes it as well, also when this process is killed. Without a run it is only a new folder.
 */
export function trackedFolder(parent: string, prefix: string) {
  const run = process.env[runFolderVariable];
  const path = realpathSync(mkdtempSync(join(parent, prefix)));
  if (!run || isInside(run, path)) return path;
  try {
    // Listed while it is still empty. A process that ends before the marker leaves nothing that could be lost.
    appendFileSync(join(run, outsideName), `${JSON.stringify(identify(path))}\n`);
    writeFileSync(join(path, markerName), readFileSync(join(run, markerName)), { mode: 0o600 });
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
  return path;
}

/** Keeps a folder from the cleanup of the whole run, because nobody knows whether something still uses it. */
export function keepEvidence(path: string, reason: string) {
  const run = process.env[runFolderVariable];
  if (!run || !existsSync(run) || !existsSync(path)) return;
  appendFileSync(join(run, keptName), `${JSON.stringify({ path: realpathSync(path), reason })}\n`);
}

function readLines<Line>(file: string): Line[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Line);
}

/** Which of these folders a process of this user works in or has a file open in. Undefined when that cannot be known. */
export function foldersInUse(paths: readonly string[]): string[] | undefined {
  // An app that was not started from a terminal can lack /usr/sbin in PATH.
  const command = existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof";
  // Its exit code is 1 as soon as one process could not be read.
  const { stdout, error } = spawnSync(command, ["-w", "-n", "-P", "-u", String(process.getuid?.()), "-Fpn"], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 256 * 1024 * 1024, timeout: 10_000, killSignal: "SIGKILL" });
  const lines = stdout?.split("\n") ?? [];
  // This process is always in a complete answer.
  if (error || !lines.includes(`p${process.pid}`)) return undefined;
  const names = lines.filter((line) => line.startsWith("n/")).map((line) => decodeLsofPath(line.slice(1)));
  return paths.filter((path) => names.some((name) => isInside(path, name)));
}

/** Why this is not the folder that the run made, or undefined. */
function mismatch({ path, dev, ino }: OwnedFolder, token: string) {
  const now = lstatSync(path, { bigint: true });
  if (!now.isDirectory() || String(now.dev) !== dev || String(now.ino) !== ino) return `${path} is not the folder that this run made any more`;
  const marker = join(path, markerName);
  const found = lstatSync(marker, { throwIfNoEntry: false })?.isFile() ? readFileSync(marker, "utf8") : undefined;
  // The marker goes last, so without it only an empty folder can be ours.
  if (found === token || (found === undefined && readdirSync(path).length === 0)) return undefined;
  return `${path} does not carry the mark of this run`;
}

const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Everything except for these paths and the way to them. It removes links, and never what they lead to. */
function empty(folder: string, kept: readonly string[], spared: readonly string[] = []) {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (spared.includes(name) || kept.includes(path)) continue;
    if (!kept.some((one) => isInside(path, one))) rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    else if (lstatSync(path).isDirectory()) empty(path, kept);
  }
}

export type Outcome =
  | { state: "removed" }
  /** Something still works in there, so it is worth another look. */
  | { state: "busy"; note: string }
  /** A fixture asked for it. Everything else is gone. */
  | { state: "kept"; note: string }
  | { state: "uncertain"; note: string };

/**
 * One attempt to remove what a run made. It can be repeated at any time, also after it was interrupted. `isWatched` is set while
 * somebody vouches that everything the run started has ended, and then it goes on where processes cannot be inspected.
 */
export function removeRun(record: RunRecord, save: (record: RunRecord) => void, { isWatched = false } = {}): Outcome {
  const problems: string[] = [];
  const root = record.folders[0];
  if (root && exists(root.path) && !mismatch(root, record.token)) {
    try {
      // First into the record, because the lists go with the folder.
      const without = <One extends { path: string }>(all: One[], known: readonly One[] = []) => all.filter(({ path }) => !known.some((one) => one.path === path));
      const outside = without(readLines<OwnedFolder>(join(root.path, outsideName)), record.folders);
      const kept = without(readLines<Evidence>(join(root.path, keptName)), record.kept);
      if (outside.length + kept.length > 0) save(Object.assign(record, { folders: [...record.folders, ...outside], kept: [...(record.kept ?? []), ...kept] }));
    } catch (error) {
      return { state: "uncertain", note: `The lists in ${root.path} cannot be read: ${errorText(error)}` };
    }
  }

  const present: OwnedFolder[] = [];
  for (const folder of record.folders.filter(({ path }) => exists(path))) {
    const problem = mismatch(folder, record.token);
    if (problem) problems.push(problem);
    else present.push(folder);
  }
  if (present.length > 0) {
    const used = foldersInUse(present.map(({ path }) => path));
    if (used === undefined && !isWatched) return { state: "uncertain", note: [`Nobody can tell whether something still uses ${present.map(({ path }) => path).join(" and ")}`, ...problems].join(". ") };
    if (used && used.length > 0) return { state: "busy", note: [`Something still uses ${used.join(" and ")}`, ...problems].join(". ") };
  }

  const kept = (record.kept ?? []).filter(({ path }) => exists(path));
  const keptPaths = kept.map(({ path }) => path);
  for (const folder of present.toReversed()) {
    try {
      const problem = mismatch(folder, record.token);
      if (problem) throw new Error(problem);
      empty(folder.path, keptPaths, own);
      if (keptPaths.some((path) => isInside(folder.path, path))) continue;
      for (const name of own.toReversed()) rmSync(join(folder.path, name), { force: true });
      try {
        rmdirSync(folder.path);
      } catch (error) {
        // Something wrote a file at the last moment. Another attempt has to know the folder again.
        writeFileSync(join(folder.path, markerName), record.token, { mode: 0o600 });
        throw error;
      }
    } catch (error) {
      problems.push(`${folder.path} could not be removed: ${errorText(error)}`);
    }
  }
  if (problems.length > 0) return { state: "uncertain", note: problems.join(". ") };
  const evidence = kept.filter(({ path }) => record.folders.some((folder) => isInside(folder.path, path)));
  if (evidence.length > 0) return { state: "kept", note: evidence.map(({ path, reason }) => `${path} (${reason})`).join(", ") };
  return { state: "removed" };
}

export const recordFile = (records: string, token: string) => join(records, `${token}.json`);
export const recordLock = (file: string) => `${file}.lock`;

export function saveRecord(file: string, record: RunRecord) {
  mkdirSync(dirname(file), { recursive: true });
  const draft = `${file}.new`;
  writeFileSync(draft, JSON.stringify(record, null, 2));
  renameSync(draft, file);
}

/** A record goes only after everything in it. */
export function removeRecord(file: string) {
  for (const path of [file, recordLock(file), `${file}.new`]) if (existsSync(path)) unlinkSync(path);
}
