import type { BaseBranch, RepositoryProblem } from "@octave/contracts";
import { verifyRepository, RepositoryError } from "../review/git.ts";
import { commitOf, git } from "../worktrees/git.ts";

const maxBranches = 1000;

/** The local branches with their last commit. Only reads. */
export async function listBranches(repository: string, ownedRefs: () => Promise<ReadonlySet<string> | undefined>): Promise<{ found: BaseBranch[] } | { problem: RepositoryProblem }> {
  try {
    await verifyRepository(repository, AbortSignal.timeout(30_000));
    const [owned, { output }] = await Promise.all([
      ownedRefs(),
      git(repository, ["for-each-ref", "--sort=-committerdate", `--count=${maxBranches}`, "--format=%(refname)%00%(objectname)%00%(committerdate:iso-strict)%00%(HEAD)%00%(contents:subject)", "refs/heads"]),
    ]);
    const found = output.split("\n").filter((line) => line !== "").map((line): BaseBranch => {
      const [ref = "", commit = "", committedAt = "", head, subject = ""] = line.split("\0");
      return { ref, name: ref.slice("refs/heads/".length), commit, committedAt, subject, isCurrent: head === "*", canReceive: owned !== undefined && !owned.has(ref) };
    });
    return { found };
  } catch (error) {
    return { problem: error instanceof RepositoryError ? error.reason : "failed" };
  }
}

export const commitOfBranch = (repository: string, ref: string) => commitOf(repository, ref);
