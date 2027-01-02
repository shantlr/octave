import { maxCommits } from "@octave/contracts";
import { WorktreeError } from "../worktrees/errors.ts";
import { changeGit, commitOf, git } from "../worktrees/git.ts";
import type { MergeIntent } from "./store.ts";

export async function isAncestor(folder: string, older: string, newer: string) {
  return (await git(folder, ["merge-base", "--is-ancestor", older, newer], { accepts: [1] })).code === 0;
}

/** The destination still has the commit that the merge put there. The commits of the branch itself can be missing, as after a squash. */
export async function isIntegrated(folder: string, { targetRef, result }: Pick<MergeIntent, "targetRef" | "result">) {
  const target = await commitOf(folder, targetRef);
  return target !== undefined && (await isAncestor(folder, result, target));
}

export async function treeOf(folder: string, commit: string) {
  return (await git(folder, ["rev-parse", "--verify", `${commit}^{tree}`])).output.trim();
}

export async function parentsOf(folder: string, commit: string) {
  return (await git(folder, ["rev-list", "--parents", "-1", commit])).output.trim().split(" ").slice(1);
}

export async function countCommits(folder: string, not: string, of: string) {
  return Number((await git(folder, ["rev-list", "--count", `${not}..${of}`])).output);
}

/** How many commits `readRange` lists for the same ends. */
export async function countOwnCommits(folder: string, { start, source, target }: { start: string; source: string; target: string | null }) {
  return Number((await git(folder, ["rev-list", "--count", `--max-count=${maxCommits}`, source, `^${start}`, ...(target === null ? [] : [`^${target}`])])).output);
}

/** Undefined when the two have no common commit. */
export async function mergeBase(folder: string, one: string, other: string) {
  const { code, output } = await git(folder, ["merge-base", one, other], { accepts: [1] });
  return code === 0 ? output.trim() : undefined;
}

export type Combined = { tree: string } | { conflicts: string[] } | { isUnsupported: true };

/** Merges two commits without a checkout or an index. Git keeps the resulting files as objects, and nothing points to them yet. */
export async function combine(checkout: string, target: string, source: string): Promise<Combined> {
  try {
    const { code, output } = await git(checkout, ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", target, source], { accepts: [1] });
    const [tree = "", ...files] = output.split("\0").filter((part) => part !== "");
    return code === 0 ? { tree } : { conflicts: [...new Set(files)] };
  } catch (error) {
    // Before 2.38, Git does not know this way to merge.
    if (error instanceof WorktreeError && error.code === "git-failed" && !(await canCombine(checkout))) return { isUnsupported: true };
    throw error;
  }
}

async function canCombine(folder: string) {
  const [, major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec((await git(folder, ["version"])).output) ?? []).map(Number);
  return major > 2 || (major === 2 && minor >= 38);
}

/** The person whose merge this is, as Git knows them. Git rejects an unset email with useConfigOnly, but accepts an explicitly empty one. */
export async function findIdentity(folder: string) {
  const { code, output } = await git(folder, ["-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT"], { accepts: [128] });
  const found = /^(.+) <(.*)> \d+ [+-]\d{4}$/.exec(output.trim());
  return code === 0 && found ? { name: found[1]!, email: found[2]! } : undefined;
}

/** Makes a commit without moving a branch. */
export async function makeCommit(folder: string, tree: string, parents: string[], message: string) {
  const identity = await findIdentity(folder);
  if (!identity) return undefined;
  const { output } = await changeGit(folder, ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-F", "-"], {
    input: message,
    variables: { GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email },
  });
  return output.trim();
}

/** In the arguments of the only command that moves the destination, so a later start can see whether it still runs. */
export const markOf = (operationId: string) => `octave.operation=${operationId}`;

/** The only place that changes a branch of the person. The result continues from the approved commit, so Git only ever moves forward. */
export async function moveDestination({ id, targetRef, target, result }: Pick<MergeIntent, "id" | "targetRef" | "target" | "result">, commonDir: string, path: string | null, reason = "octave: merge an implementation") {
  // Tidying up would run in the background, long after this.
  const settings = ["-c", markOf(id), "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
  if (path === null) return void (await changeGit(commonDir, [...settings, "update-ref", "-m", reason, targetRef, result, target]));
  // Moves the branch, the index and the files together, or refuses. It overwrites neither edits nor ignored files, whatever the settings of the branch say.
  await changeGit(path, [...settings, "merge", "--ff-only", "--no-squash", "--commit", "--no-autostash", "--no-overwrite-ignore", "--no-verify-signatures", "--no-stat", "--quiet", result]);
}
