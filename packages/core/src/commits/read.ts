import { stat } from "node:fs/promises";
import { maxCommits, type Commit, type CommitBranch, type CommitFiles, type CommitHistory, type CommitQuery, type ImplementationCommits } from "@octave/contracts";
import { git, gitPaths, gitText, RepositoryError } from "../review/git.ts";

const maxFiles = 200;
const heads = "refs/heads/";
const remotes = "refs/remotes/";

/** Undefined when the branch of the question is gone. */
export async function readHistory(root: string, { ref, hidesRemotes, limit }: CommitQuery, signal: AbortSignal): Promise<Omit<CommitHistory, "fetchedAt"> | undefined> {
  const [branches, hasRemote] = await Promise.all([readBranches(root, signal), readHasRemote(root, signal)]);
  const chosen = ref === null ? branches.filter(({ isRemote }) => !isRemote || !hidesRemotes) : branches.filter((branch) => branch.ref === ref);
  if (ref !== null && chosen.length === 0) return undefined;
  // From the commits that were just read, because a branch can move in between.
  const tips = [...new Set(chosen.map(({ tip }) => tip))];
  const [found, remoteOnly] = await Promise.all([readCommits(root, tips, limit + 1, signal), hidesRemotes ? new Set<string>() : readRemoteOnly(root, branches, signal)]);
  const commits = found.slice(0, limit).map((commit) => ({ ...commit, isRemoteOnly: remoteOnly.has(commit.hash) }));
  return { branches, commits, hasMore: found.length > limit, hasRemote };
}

/** What `source` has that neither `start` nor `target` has. A merge of the destination stays, without the commits that it brought in. */
export async function readRange(root: string, { start, source, target }: { start: string; source: string; target: string | null }, signal: AbortSignal): Promise<ImplementationCommits> {
  const [commits, [first]] = await Promise.all([
    readCommits(root, [source, `^${start}`, ...(target === null ? [] : [`^${target}`])], maxCommits, signal),
    readCommits(root, [start], 1, signal),
  ]);
  if (!first) throw new RepositoryError("failed");
  const own = (commit: Omit<Commit, "isRemoteOnly">) => ({ ...commit, isRemoteOnly: false });
  return { commits: commits.map(own), start: own(first) };
}

async function readBranches(root: string, signal: AbortSignal): Promise<CommitBranch[]> {
  const format = ["%(refname)", "%(objectname)", "%(objecttype)", "%(symref)", "%(HEAD)", "%(upstream)", "%(upstream:track,nobracket)"].join("%00");
  // The most recent work first.
  const output = await gitText(root, ["for-each-ref", "--sort=refname", "--sort=-committerdate", `--format=${format}`, heads, remotes], { signal });
  const rows = (output ? output.split("\n") : []).map((line) => {
    const [ref, tip, kind, target, head, upstream, track] = line.split("\0") as [string, string, string, string, string, string, string];
    return { ref, tip, kind, target, isCheckedOut: head === "*", upstream, track };
  });
  // `origin/HEAD` only names the main branch of a remote.
  const mainOfRemote = rows.find(({ ref, target }) => ref === `${remotes}origin/HEAD` && target !== "")?.target.slice(`${remotes}origin/`.length);
  const locals = rows.filter(({ ref }) => ref.startsWith(heads));
  const named = (name: string | undefined) => locals.find(({ ref }) => ref === heads + name);
  const main = named(mainOfRemote) ?? named("main") ?? named("master") ?? locals.find(({ isCheckedOut }) => isCheckedOut) ?? locals[0];
  const branches = rows
    .filter(({ kind, target }) => kind === "commit" && target === "")
    .map(({ ref, tip, upstream, track }) => {
      const isRemote = ref.startsWith(remotes);
      const isTracked = !isRemote && upstream.startsWith(remotes) && track !== "gone";
      const count = (name: string) => Number(new RegExp(`${name} (\\d+)`).exec(track)?.[1] ?? 0);
      return {
        ref,
        tip,
        isRemote,
        name: ref.slice(isRemote ? remotes.length : heads.length),
        isDefault: ref === main?.ref,
        upstream: isTracked ? { name: upstream.slice(remotes.length), ahead: count("ahead"), behind: count("behind") } : null,
      };
    });
  const rank = ({ isDefault, isRemote }: CommitBranch) => (isDefault ? 0 : isRemote ? 2 : 1);
  return branches.sort((one, other) => rank(one) - rank(other));
}

async function readHasRemote(root: string, signal: AbortSignal) {
  return !!(await gitText(root, ["remote"], { signal }));
}

const fields = ["%H", "%h", "%P", "%p", "%an", "%ct", "%s"];

/** With `^` before it, a tip takes away what it reaches. */
async function readCommits(root: string, tips: string[], limit: number, signal: AbortSignal) {
  // Without a tip, Git would start from the checkout.
  if (tips.length === 0) return [];
  // A name or subject can have any character except NUL, so each field ends with one.
  const args = ["log", "--stdin", "--date-order", `--max-count=${limit}`, "--no-patch", "--no-show-signature", "--no-color", "--encoding=UTF-8", `--format=tformat:${fields.join("%x00")}%x00`];
  const parts = (await git(root, args, { signal, input: tips.map((tip) => `${tip}\n`).join("") }))?.toString().split("\0") ?? [];
  const commits: Omit<Commit, "isRemoteOnly">[] = [];
  for (let at = 0; at + fields.length < parts.length; at += fields.length) {
    const [hash, shortHash, parents, shortParents, author, seconds, subject] = parts.slice(at, at + fields.length) as [string, string, string, string, string, string, string];
    // The line break belongs to the end of the commit before.
    commits.push({ hash: hash.trimStart(), shortHash, parents: words(parents), shortParents: words(shortParents), author, at: Number(seconds) * 1000, subject });
  }
  return commits;
}

const words = (text: string) => (text === "" ? [] : text.split(" "));

/** The commits that somebody without the remote branches would not have. */
async function readRemoteOnly(root: string, branches: CommitBranch[], signal: AbortSignal) {
  const remote = branches.filter(({ isRemote }) => isRemote);
  if (remote.length === 0) return new Set<string>();
  const input = branches.map(({ tip, isRemote }) => `${isRemote ? "" : "^"}${tip}\n`).join("");
  return new Set((await gitText(root, ["rev-list", "--stdin"], { signal, input }))?.split("\n"));
}

/** A merge shows what it brought into its first parent. */
export async function readFiles(root: string, hash: string, signal: AbortSignal): Promise<CommitFiles> {
  const parent = await gitText(root, ["rev-parse", "--verify", "--quiet", `${hash}^1`], { signal });
  const range = parent ? [parent, hash] : ["--root", "--no-commit-id", hash];
  const paths = await gitPaths(root, ["diff-tree", "-r", "-z", "-M", "--name-only", "--no-ext-diff", "--no-textconv", ...range], { signal });
  return { paths: paths.slice(0, maxFiles), omitted: Math.max(0, paths.length - maxFiles) };
}

/** Git writes this file on every fetch, also on one from a terminal. It is empty after a failed one. */
export async function fetchRecord(root: string, signal: AbortSignal) {
  const path = await gitText(root, ["rev-parse", "--path-format=absolute", "--git-path", "FETCH_HEAD"], { signal });
  const stats = path ? await stat(path).catch(() => undefined) : undefined;
  return stats && stats.size > 0 ? { path: path!, at: stats.mtimeMs } : undefined;
}
