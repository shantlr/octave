import { existsSync } from "node:fs";
import { join } from "node:path";
import type { MergeBlock } from "@octave/contracts";
import { findUnsavedWork } from "../worktrees/cleanup-checks.ts";
import type { CleanupBlockerCode } from "../worktrees/errors.ts";
import { git, listAdminFolders, listWorktrees, readIfPresent } from "../worktrees/git.ts";
import { canonicalPath, inodeOf, isSamePath } from "../worktrees/paths.ts";

export interface Block {
  code: MergeBlock;
  message: string;
  files?: string[];
  count?: number;
}

/** Without a path, no folder has the branch checked out, and only the branch itself moves. */
export type Destination = { path: string; inode: string } | { path: null };

/** Where a branch is checked out, and whether that folder can take a merge. Changes nothing. */
export async function lookAtDestination(commonDir: string, ref: string): Promise<{ destination: Destination } | { block: Block }> {
  const refuse = (code: MergeBlock, message: string, count?: number) => ({ block: { code, message, ...(count !== undefined && { count }) } });
  const name = ref.slice("refs/heads/".length);
  const places = (await listWorktrees(commonDir)).filter(({ branch }) => branch === ref);
  if (places.length > 1) return refuse("target-ambiguous", `${name} is checked out in ${places.length} folders. Switch all but one of them to another branch.`);
  // During a rebase or a bisect, the folder is on no branch, but it still counts on this one.
  if ([commonDir, ...listAdminFolders(commonDir).map(({ folder }) => folder)].some((folder) => isHeldBy(folder, ref))) return refuse("target-busy", `A rebase or bisect of ${name} is not finished. Finish or abort it first.`);
  const [place] = places;
  if (!place) return { destination: { path: null } };

  const path = canonicalPath(place.path);
  if (!path) return refuse("target-unavailable", `${name} is checked out at ${place.path}, but that folder is not there. Bring it back, or run git worktree prune.`);
  const { code, output } = await git(path, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--absolute-git-dir", "--symbolic-full-name", "HEAD"], { accepts: [128] });
  const [top = "", common = "", gitDir = "", head] = output.split("\n");
  const isIt = code === 0 && isSamePath(canonicalPath(top) ?? top, path) && isSamePath(canonicalPath(common) ?? common, canonicalPath(commonDir) ?? commonDir) && head === ref;
  if (!isIt) return refuse("target-unavailable", `Git says that ${name} is checked out at ${place.path}, but another folder is there. Look at git worktree list.`);

  const work = await findUnsavedWork(path, gitDir);
  const countOf = (...codes: CleanupBlockerCode[]) => work.filter((blocker) => codes.includes(blocker.code)).reduce((sum, blocker) => sum + (blocker.count ?? 1), 0);
  if (countOf("git-operation-unfinished") > 0) return refuse("target-busy", `Another Git operation is not finished in ${path}. Finish or abort it first.`);
  const edits = countOf("tracked-edits", "untracked-files");
  if (edits > 0) return refuse("target-dirty", `${path} has ${edits === 1 ? "a file" : `${edits} files`} with changes that are not committed. Commit or move them first. Octave does not touch them.`, edits);
  if (countOf("hidden-edits-possible") > 0) return refuse("target-dirty", `Some files in ${path} are marked assume-unchanged or skip-worktree, so nobody can tell whether they have changes. Remove the marks first.`);
  return { destination: { path, inode: inodeOf(path) } };
}

function isHeldBy(folder: string, ref: string) {
  const isNamed = (file: string) => {
    const text = readIfPresent(join(folder, file));
    return text === ref || text === ref.slice("refs/heads/".length);
  };
  return isNamed("rebase-merge/head-name") || isNamed("rebase-apply/head-name") || (existsSync(join(folder, "BISECT_LOG")) && isNamed("BISECT_START"));
}
