import { copyFile, lstat, mkdir, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRepositoryPath, type LineCounts } from "@octave/contracts";
import { disabledHooks } from "../worktrees/git.ts";
import { git, gitPaths, gitText, readSettings, RepositoryError, verifyRepository, type GitOptions } from "./git.ts";

type Folder = { path: string; index: string; options: GitOptions };

/** Works with a copy of the index, so the checkout never notices, not even when somebody commits there meanwhile. */
async function withIndex<Result>(root: string, signal: AbortSignal | undefined, work: (folder: Folder) => Promise<Result>): Promise<Result> {
  await verifyRepository(root, signal);
  const settings = await readSettings(root, signal);
  // Line endings that cannot come back would otherwise end it. A split index would leave its half in the repository.
  const config = [...(settings.config ?? []), ...(await disabledHooks(root)), ["core.safecrlf", "false"], ["core.splitIndex", "false"]] as const;
  const path = await mkdtemp(join(tmpdir(), "octave-snapshot-"));
  try {
    const index = join(path, "index");
    const source = await gitText(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"], { signal });
    // There is none before the first file is added.
    const stats = await lstat(source!).catch(() => undefined);
    if (stats) {
      await copyFile(source!, index);
      // Git trusts the index about files that are older than it. A new date would hide an edit right after the last commit.
      const time = Math.floor(stats.mtimeMs / 1000);
      await utimes(index, time, time);
    }
    return await work({ path, index, options: { signal, config, variables: { GIT_INDEX_FILE: index } } });
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}

/** Everything that is not ignored, as it is on disk. A file that nobody can read stays as it was. */
async function writeTree(root: string, options: GitOptions) {
  await git(root, ["add", "--all", "--ignore-errors"], options);
  return nameOf(await gitText(root, ["write-tree", "--missing-ok"], options));
}

function nameOf(tree: string | undefined) {
  if (!tree) throw new RepositoryError("failed");
  return tree;
}

/**
 * Keeps the files of a checkout in Git, as a tree that nothing points to yet. With `since`, a file of that tree is only missing when it
 * is really gone, and not when the checkout has begun to ignore it.
 */
export async function captureTree(root: string, { since, signal }: { since?: string; signal?: AbortSignal } = {}) {
  return withIndex(root, signal, async ({ options }) => {
    const tree = await writeTree(root, options);
    if (since === undefined || since === tree) return tree;
    const missing = await gitPaths(root, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", "--diff-filter=D", since, tree], options);
    const kept: string[] = [];
    for (const path of missing) {
      const stats = isRepositoryPath(path) ? await lstat(join(root, path)).catch(() => undefined) : undefined;
      if (stats?.isFile() || stats?.isSymbolicLink()) kept.push(path);
    }
    if (kept.length === 0) return tree;
    await git(root, ["update-index", "--add", "-z", "--stdin"], { ...options, input: kept.map((path) => `${path}\0`).join("") });
    return nameOf(await gitText(root, ["write-tree", "--missing-ok"], options));
  });
}

export async function countLines(root: string, from: string, to: string, options: GitOptions = {}): Promise<LineCounts> {
  const output = await gitText(root, ["diff-tree", "-r", "-M", "--numstat", "--minimal", "--no-ext-diff", "--no-textconv", from, to], options);
  const counts = { added: 0, removed: 0 };
  for (const line of output?.split("\n") ?? []) {
    // A binary file has a dash instead of both.
    const [, added, removed] = /^(\d+)\t(\d+)\t/.exec(line) ?? [];
    counts.added += Number(added ?? 0);
    counts.removed += Number(removed ?? 0);
  }
  return counts;
}

/** Of the working tree against a tree or a commit. The repository gets no object from this. */
export async function countWorkingLines(root: string, base: string, signal: AbortSignal): Promise<LineCounts> {
  return withIndex(root, signal, async ({ path, options }) => {
    const objects = join(path, "objects");
    await mkdir(objects);
    const own = await gitText(root, ["rev-parse", "--path-format=absolute", "--git-path", "objects"], { signal });
    const apart = { ...options, variables: { ...options.variables, GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(own) } };
    return countLines(root, base, await writeTree(root, apart), apart);
  });
}
