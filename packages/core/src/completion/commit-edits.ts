import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { changeGit, git } from "../worktrees/git.ts";
import { makeCommit, treeOf } from "./merge-git.ts";

/** Polling a review must not stage files or write their contents to Git. Include
 * file metadata so another edit to an already modified path expires consent. */
export async function pendingEdits(path: string) {
  const status = await git(path, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"]);
  const entries = status.output.split("\0").filter(Boolean);
  const hash = createHash("sha256").update(status.output);
  for (const entry of entries) {
    const info = lstatSync(join(path, entry.slice(3)), { bigint: true, throwIfNoEntry: false });
    if (info) hash.update(`${info.ino}:${info.ctimeNs}:${info.size}:${info.mode}\0`);
  }
  // A staged deletion followed by a new file at the same path appears twice.
  // An ignored replacement, by contrast, must stay out of the commit.
  const untracked = new Set(entries.filter((entry) => entry.startsWith("?? ")).map((entry) => entry.slice(3)));
  const staged = entries.filter((entry) => entry[0] !== " " && entry[0] !== "?");
  const mixed = staged.filter((entry) => entry[1] !== " " || untracked.has(entry.slice(3)));
  const stagedOnly: string[] = [];
  if (staged.length) {
    // Even when status and the working files stay the same, staging can change.
    hash.update((await git(path, ["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", "--"])).output);
  }
  if (mixed.length) {
    const diff = await git(path, ["diff", "--name-only", "--no-renames", "-z", "HEAD", "--"]);
    const changed = new Set(diff.output.split("\0"));
    for (const entry of mixed) {
      const file = entry.slice(3);
      if (entry[0] === "D" || entry[1] === "D" || !changed.has(file)) stagedOnly.push(file);
    }
  }
  return { entries, stagedOnly, hasMixedEdits: mixed.length > 0, version: hash.digest("hex") };
}

/** Use the index lock as a private index. A refusal leaves the original staging
 * intact. Move only the reviewed branch, and only from its reviewed commit. */
export async function commitEdits(path: string, branch: string, head: string, version: string, title: string, canCommit: () => boolean) {
  const index = (await git(path, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).output.trimEnd();
  const lock = index + ".lock";
  const variables = { GIT_INDEX_FILE: lock };
  closeSync(openSync(lock, "wx"));
  let installed = false;
  try {
    // Keep Git's staged additions and removals, without copying cached file
    // timestamps that could hide a same-size edit made just after staging.
    const indexEntries = await git(path, ["ls-files", "--stage", "-z"], { isRaw: true });
    await changeGit(path, ["read-tree", "--empty"], { variables });
    await changeGit(path, ["update-index", "-z", "--index-info"], { variables, input: indexEntries.output, isRaw: true });
    await changeGit(path, ["add", "--all"], { variables });
    const tree = (await changeGit(path, ["write-tree"], { variables })).output.trim();
    if (tree === (await treeOf(path, head))) return;
    const pending = await pendingEdits(path);
    if (pending.version !== version || pending.stagedOnly.length) return;
    // Refuse both an extra file and a reviewed change that would disappear.
    const approved = new Set(pending.entries.map((entry) => entry.slice(3)));
    const staged = await git(path, ["diff", "--name-only", "--no-renames", "-z", head, tree, "--"]);
    const included = staged.output.split("\0").filter(Boolean);
    if (included.length !== approved.size || included.some((file) => !approved.has(file))) return;
    const commit = await makeCommit(path, tree, [head], title + "\n");
    if (!commit) return;
    const ref = `refs/heads/${branch}`;
    if ((await git(path, ["symbolic-ref", "HEAD"])).output.trim() !== ref || !canCommit()) return;
    await changeGit(path, ["update-ref", "-m", "octave: commit before merge", ref, commit, head]);
    renameSync(lock, index);
    installed = true;
    return commit;
  } finally {
    if (!installed) rmSync(lock, { force: true });
  }
}
