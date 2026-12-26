import { git as run } from "../../worktrees/git.ts";

/** What Git can prove about commits. Only reads, and never looks at a message, an author or a date. */

/** More history than this since a merge is not searched, and nothing is claimed about it. */
const maxCommits = 2000;
/** More paths than this do not fit into every command line, so whole commits are compared then. */
const maxPaths = 500;

/** Replaced objects would let a repository say that its history is another one. Config that shapes a patch is fixed. */
const git = (repository: string, args: string[], options?: Parameters<typeof run>[2]) => run(repository, ["--no-replace-objects", "--literal-pathspecs", "-c", "core.quotePath=true", "-c", "diff.orderFile=/dev/null", ...args], options);
const lines = (output: string) => output.split("\n").filter((line) => line !== "");

/** The local branches with their commits. */
export async function readBranches(repository: string): Promise<ReadonlyMap<string, string>> {
  const { output } = await git(repository, ["for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads"]);
  return new Map(lines(output).map((line) => line.split("\0") as [string, string]));
}

/** Whether `commit` is a part of the history of `head`. Throws when one of the two is not there, so a missing commit is never a "no". */
export async function contains(repository: string, head: string, commit: string) {
  return (await git(repository, ["merge-base", "--is-ancestor", commit, head], { accepts: [1] })).code === 0;
}

/** Whether the branch itself was once at `commit`, after `since`. The commits that a merge brought were not. */
export async function wasAt(repository: string, head: string, commit: string, since: string) {
  return lines((await git(repository, ["rev-list", "--first-parent", `${since}..${head}`])).output).includes(commit);
}

/** Its history ends early, so nothing can be said to be missing from it. */
export async function isShallow(repository: string) {
  return (await git(repository, ["rev-parse", "--is-shallow-repository"])).output.trim() !== "false";
}

export async function countCommits(repository: string, from: string, to: string) {
  return Number((await git(repository, ["rev-list", "--count", `${from}..${to}`])).output);
}

/** `reverted`: everything was taken back. `partly-reverted`: only some of the commits. */
export type Effect = { state: "present" } | { state: "reverted" | "partly-reverted"; /** The commits that took it back. */ by: string[] };

/**
 * What later commits did to a merged change. Only an exact opposite counts, compared as patches. What a message says about a
 * revert proves nothing, and a revert that had to be adapted is not recognized. Undefined when there is too much to compare.
 */
export async function findEffect(repository: string, { source, before, target }: { source: string; /** Where the destination was while it did not have the change. */ before: string; target: string }): Promise<Effect | undefined> {
  const { merge, later } = (await findArrival(repository, source, target)) ?? {};
  if (!later) return undefined;
  if (later.length === 0) return { state: "present" };

  const base = lines((await git(repository, ["merge-base", before, source], { accepts: [1] })).output)[0];
  const ranges = [...(base === undefined ? [] : [[base, source]]), ...(merge === undefined ? [] : [[`${merge}^1`, merge]])] as [string, string][];
  const paths = [...new Set((await Promise.all(ranges.map(([from, to]) => git(repository, ["diff", "--name-only", "--no-renames", "-z", from, to])))).flatMap(({ output }) => output.split("\0").filter((path) => path !== "")))];
  if (paths.length === 0) return { state: "present" };
  const limit = paths.length > maxPaths ? [] : ["--", ...paths];

  const wholes = new Set(await Promise.all(ranges.map(([from, to]) => patchOf(repository, [from, to], limit))));
  wholes.delete(undefined);
  const own = lines((await git(repository, ["rev-list", "--first-parent", "--no-merges", `--max-count=${maxCommits + 1}`, source, `^${before}`, ...(merge === undefined ? [] : [`^${merge}^1`])])).output);
  if (own.length > maxCommits) return undefined;
  const [parts, opposites] = [await patchesOf(repository, own, limit), await patchesOf(repository, own, limit, true)];
  const known = [...parts.values(), ...opposites.values()];
  // Commits that repeat or undo each other cannot be told apart later. Then only the whole change counts.
  const units = new Map(new Set(known).size === known.length ? [...parts].map(([commit, patch]) => [patch, commit]) : []);

  const [applied, undone] = [await patchesOf(repository, later, limit), await patchesOf(repository, later, limit, true)];
  /** By commit of the change, what took it back. */
  const gone = new Map<string, string>();
  let whole: string | undefined;
  for (const commit of later) {
    const [does, undoes] = [applied.get(commit), undone.get(commit)];
    const [added, removed] = [does === undefined ? undefined : units.get(does), undoes === undefined ? undefined : units.get(undoes)];
    if (undoes !== undefined && wholes.has(undoes)) whole = commit;
    else if (does !== undefined && wholes.has(does)) {
      whole = undefined;
      gone.clear();
    } else if (removed !== undefined) gone.set(removed, commit);
    else if (added !== undefined) {
      // A part came back after the whole was taken away.
      if (whole !== undefined) for (const unit of units.values()) gone.set(unit, whole);
      whole = undefined;
      gone.delete(added);
    }
  }
  if (whole !== undefined) return { state: "reverted", by: [whole] };
  if (gone.size === 0) return { state: "present" };
  return { state: gone.size === units.size ? "reverted" : "partly-reverted", by: [...new Set(gone.values())] };
}

/** The merge commit that brought `source` into the main line of `target`, if there was one, and what came after it in order. */
async function findArrival(repository: string, source: string, target: string) {
  const { output } = await git(repository, ["rev-list", "--first-parent", "--reverse", `--max-count=${maxCommits + 1}`, `${source}..${target}`]);
  const line = lines(output);
  if (line.length > maxCommits) return undefined;
  let [low, high] = [0, line.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (await contains(repository, line[middle]!, source)) high = middle;
    else low = middle + 1;
  }
  const first = line[low];
  if (first === undefined) return { merge: undefined, later: [] };
  // After a fast-forward, the first later commit stands directly on the change.
  const isMerge = !(await contains(repository, `${first}^1`, source));
  return isMerge ? { merge: first, later: line.slice(low + 1) } : { merge: undefined, later: line.slice(low) };
}

/** Without prefixes, because the opposite of a patch would have them the other way around. */
const shape = ["--no-prefix", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--full-index", "--binary", "--unified=3", "--inter-hunk-context=0", "--diff-algorithm=myers", "--no-indent-heuristic", "--ignore-submodules=none", "--submodule=short"];

/** The same change gives the same ID, wherever its lines are by now. Every space counts. */
async function readIds(repository: string, patch: string) {
  const { output } = await git(repository, ["patch-id", "--verbatim"], { input: patch, isRaw: true });
  return lines(output).map((line) => line.split(" ") as [string, string]);
}

async function patchOf(repository: string, [from, to]: [string, string], limit: string[]) {
  const { output } = await git(repository, ["diff", ...shape, from, to, ...limit], { isRaw: true });
  return (await readIds(repository, output))[0]?.[0];
}

/** By commit, each compared with its first parent. A commit without a change here is left out. */
async function patchesOf(repository: string, commits: readonly string[], limit: string[], isReversed = false) {
  if (commits.length === 0) return new Map<string, string>();
  const { output } = await git(repository, ["log", "--stdin", "--no-walk=unsorted", "--diff-merges=first-parent", "-p", "--no-notes", "--no-show-signature", "--no-decorate", "--format=commit %H", ...(isReversed ? ["-R"] : []), ...shape, ...limit], { input: `${commits.join("\n")}\n`, isRaw: true });
  return new Map((await readIds(repository, output)).map(([patch, commit]) => [commit, patch]));
}
