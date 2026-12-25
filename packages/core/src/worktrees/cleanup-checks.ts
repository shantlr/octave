import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CleanupBlocker, CleanupBlockerCode } from "./errors.ts";
import { git } from "./git.ts";

/** Work in a checkout that would be lost with it. Ignored files do not count, as in Git. Reads names and states, never contents. */
export async function findUnsavedWork(checkout: string, adminFolder: string): Promise<CleanupBlocker[]> {
  const [status, index, privateRefs] = await Promise.all([
    git(checkout, ["status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"]),
    git(checkout, ["ls-files", "-z", "--stage", "-v"], { isRaw: true }),
    git(checkout, ["for-each-ref", "--format=x", "refs/worktree", "refs/bisect", "refs/rewritten"]),
  ]);
  const unsavedCommits = await countUnsavedCommits(checkout);
  const counts = new Map<CleanupBlockerCode, number>();
  const count = (code: CleanupBlockerCode) => counts.set(code, (counts.get(code) ?? 0) + 1);

  for (const entry of status.output.split("\0")) {
    if (entry.startsWith("? ")) count("untracked-files");
    else if (/^[12u] /.test(entry)) count(entry.split(" ")[2]?.startsWith("S") ? "submodule-changes" : "tracked-edits");
  }
  for (const entry of index.output.split("\0").filter((line) => line !== "")) {
    // "H 100644 <hash> 0\tpath". A lowercase letter means that Git was told not to look for edits.
    const path = Buffer.concat([Buffer.from(`${checkout}/`), Buffer.from(entry.slice(entry.indexOf("\t") + 1), "latin1")]);
    const [tag = "", mode] = entry.split(" ");
    if (tag !== tag.toUpperCase() || (tag === "S" && existsSync(path))) count("hidden-edits-possible");
    // Git's status is silent about files in a submodule that was never set up.
    if (mode === "160000" && !isEmptyOrMissing(path)) count("submodule-changes");
  }
  for (const line of privateRefs.output.split("\n")) if (line !== "") count("private-refs");
  if (unsavedCommits > 0) counts.set("unsaved-commits", unsavedCommits);
  // Stays after git submodule deinit, and Git refuses to remove a worktree that has it.
  if (existsSync(join(adminFolder, "modules"))) count("submodule-data");

  const unfinished = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "rebase-merge", "rebase-apply", "sequencer", "index.lock"];
  if (unfinished.some((name) => existsSync(join(adminFolder, name)))) count("git-operation-unfinished");

  const advice = adviceFor(adminFolder);
  return [...counts].map(([code, number]) => ({ code, count: number, message: advice[code] ?? code }));
}

/** Commits that only the checkout's own history of HEAD still knows, such as those made without a branch. Git deletes that history with the checkout. */
async function countUnsavedCommits(checkout: string) {
  const { output } = await git(checkout, ["reflog", "show", "--format=%H %gs", "HEAD"]);
  // The steps of a rebase are left behind on purpose.
  const visited = output.split("\n").filter((line) => line !== "" && !/^\S+ rebase\b/.test(line)).map((line) => line.split(" ")[0]);
  if (visited.length === 0) return 0;
  // Replaced commits, as after an amend, stay in the history of the branch, which Git keeps.
  const branch = (await git(checkout, ["symbolic-ref", "--quiet", "HEAD"], { accepts: [1] })).output.trim();
  const kept = branch === "" ? "" : (await git(checkout, ["reflog", "show", "--format=^%H", branch, "--"])).output;
  const input = `${visited.join("\n")}\n${kept}`;
  const { output: count } = await git(checkout, ["rev-list", "--count", "--ignore-missing", "--stdin", "--not", "--branches", "--tags", "--remotes"], { input });
  return Number(count);
}

const adviceFor = (adminFolder: string): Partial<Record<CleanupBlockerCode, string>> => ({
  "tracked-edits": "Tracked files have edits. Commit or undo them.",
  "untracked-files": "There are files that Git does not track. Commit, move or delete them.",
  "submodule-changes": "A submodule is set up or changed here. Save its work, then run git submodule deinit for it.",
  "submodule-data": `Git keeps the commits of this checkout's submodules in ${join(adminFolder, "modules")}. Push what you need, then delete that folder.`,
  "hidden-edits-possible": "Some files are marked assume-unchanged or skip-worktree, so Git cannot tell whether they have edits. Remove the marks.",
  "private-refs": "This checkout has refs of its own that would go away with it. Turn them into branches or delete them.",
  "unsaved-commits": "Commits were made here that are on no branch. Find them with git reflog, and make a branch for them.",
  "git-operation-unfinished": "A merge, rebase or other Git operation is not finished here. Finish or abort it.",
});

function isEmptyOrMissing(path: Buffer) {
  const stats = statSync(path, { throwIfNoEntry: false });
  return !stats || (stats.isDirectory() && readdirSync(path).length === 0);
}
