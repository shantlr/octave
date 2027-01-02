import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { desktopRoot } from "./launch.ts";
import { holdLock, tryLock } from "./test-lock.ts";

/**
 * What Playwright has compiled of the test files. Each run of this checkout uses it again. It is beside the builds and not in the
 * temporary folder of a run, and goes with the checkout.
 */
export const transformFolder = join(desktopRoot, "out", "test-transforms");
/** Bytes on the disk. Playwright replaces the entry of a changed file, so only many renamed files or versions reach this. */
export const transformBudget = 128 * 1024 * 1024;

const lockOf = (folder: string) => `${folder}.db`;

/** Nobody removes an entry until this is given back or the process ends. */
export function holdTransforms(folder = transformFolder) {
  mkdirSync(dirname(folder), { recursive: true });
  const release = holdLock(lockOf(folder));
  if (!release) throw new Error("The cache of compiled test files is being cleaned. Try again.");
  return release;
}

/** The code and its source map, which are only useful together. */
interface Entry {
  files: string[];
  bytes: number;
  writtenAt: number;
}

function entriesOf(folder: string) {
  const entries = new Map<string, Entry>();
  for (const file of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    const { blocks, mtimeMs } = lstatSync(path);
    const name = path.replace(/\.(?:js|map)$/, "");
    const entry = entries.get(name) ?? { files: [], bytes: 0, writtenAt: 0 };
    entries.set(name, { files: [...entry.files, path], bytes: entry.bytes + blocks * 512, writtenAt: Math.max(entry.writtenAt, mtimeMs) });
  }
  return [...entries.values()];
}

/**
 * Removes the oldest entries when there are too many. Playwright compiles again what is missing. While another run uses the cache,
 * it stays as it is, and the last of these runs looks again.
 */
export function pruneTransforms(folder = transformFolder, budget = transformBudget): { state: "small" | "pruned" | "busy"; bytes?: number } {
  if (!existsSync(folder)) return { state: "small", bytes: 0 };
  const unlock = tryLock(lockOf(folder), "unit");
  if (!unlock) return { state: "busy" };
  try {
    const entries = entriesOf(folder).toSorted((a, b) => a.writtenAt - b.writtenAt);
    let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    if (bytes <= budget) return { state: "small", bytes };
    for (const entry of entries) {
      // Some room, so that the next run does not have to do this again.
      if (bytes <= budget * 0.75) break;
      for (const file of entry.files) rmSync(file, { force: true });
      bytes -= entry.bytes;
    }
    return { state: "pruned", bytes };
  } finally {
    unlock();
  }
}
