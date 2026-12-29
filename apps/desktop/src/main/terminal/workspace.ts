import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
// By its path, because core does not export the worktrees yet. A type leaves nothing in the build.
import type { WorktreeBinding } from "../../../../../packages/core/src/worktrees/index.ts";

export type { WorktreeBinding };

export type ImplementationWorkspace =
  | { status: "ready"; binding: WorktreeBinding }
  /** `code` can be logged. `message` tells the person what to do. */
  | { status: "unavailable"; code: string; message: string; implementationId?: string };

/** Belongs to the host. Only it knows which implementation a discussion has, and it checks the checkout on every call. */
export type ResolveImplementationWorkspace = (discussionId: string) => Promise<ImplementationWorkspace>;

/** Changes when the folder is replaced, also by a copy at the same place. Undefined when no real folder is there. */
export function folderIdentity(path: string): string | undefined {
  try {
    const stats = lstatSync(path, { bigint: true });
    return stats.isDirectory() ? `${stats.dev}:${stats.ino}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The host has checked the binding, but time has passed since. This looks once more, right before a program starts:
 * the folder is a linked checkout of that repository on that branch. The original checkout never passes, because its
 * `.git` is a folder.
 */
export function isCheckoutOf({ path, branch, repository }: Pick<WorktreeBinding, "path" | "branch"> & { repository: { commonDir: string } }): boolean {
  try {
    if (folderIdentity(path) === undefined || !isSame(realpathSync.native(path), path)) return false;
    const link = join(path, ".git");
    if (!lstatSync(link).isFile()) return false;
    const gitFolder = realpathSync.native(resolve(path, readFileSync(link, "utf8").replace(/^gitdir: /, "").trimEnd()));
    if (!isSame(dirname(gitFolder), join(realpathSync.native(repository.commonDir), "worktrees"))) return false;
    return readFileSync(join(gitFolder, "HEAD"), "utf8").trimEnd() === `ref: refs/heads/${branch}`;
  } catch {
    return false;
  }
}

export function isFolder(path: string) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** What Git has checked out there, without starting Git. Null for a single commit and outside of a repository. */
export function branchOf(folder: string): string | null {
  try {
    const link = join(folder, ".git");
    const gitFolder = statSync(link).isFile() ? resolve(folder, readFileSync(link, "utf8").replace(/^gitdir: /, "").trimEnd()) : link;
    return /^ref: refs\/heads\/(.+)$/.exec(readFileSync(join(gitFolder, "HEAD"), "utf8").trimEnd())?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Git on macOS rewrites accents, and the file system keeps them. */
function isSame(left: string, right: string) {
  return left.normalize("NFC") === right.normalize("NFC");
}
