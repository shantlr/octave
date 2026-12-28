import type { WorkspaceChange } from "@octave/contracts";
import { isIntegrated } from "../completion/merge-git.ts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import type { Implementations } from "../implementations/implementations.ts";
import { toView } from "../implementations/store.ts";
import { readBranches } from "../memory/lifecycle/git-evidence.ts";
import type { Store } from "../store.ts";
import { WorktreeError } from "../worktrees/index.ts";

interface Host {
  store: Store;
  record: RecordDiagnostic;
  implementations: Implementations;
  change: (work: () => WorkspaceChange[]) => void;
}

type Merged = ReturnType<Store["completions"]["merged"]>[number];

/**
 * The branches that are left of merged implementations. Starts from the records of Octave and never from the names in a repository,
 * because a branch of somebody else can be called `octave/…` too. Whatever cannot be read counts as a reason to keep a branch.
 */
export class MergedBranches {
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  async count(now: number) {
    let count = 0;
    for (const merged of await this.#candidates(now)) if (await this.#isLeftOver(merged)) count++;
    return count;
  }

  /** Returns how many it deleted. `mayGoOn` is asked before each. */
  async clean(now: number, mayGoOn: () => boolean) {
    const { store, implementations, change, record } = this.#host;
    let deleted = 0;
    for (const merged of await this.#candidates(now)) {
      if (!mayGoOn()) break;
      const implementation = store.implementations.find(merged.implementationId)!;
      const access = implementations.accessTo(implementation);
      if (!access) continue;
      const { id } = implementation;
      try {
        // Everything is looked at again, because waiting for the repository can take a while.
        const isDeleted = await access.worktrees.deleteBranch(access.key, merged, async (commonDir) => mayGoOn() && this.#isDue(merged, now) && !this.#isStartingPoint(merged) && (await isIntegrated(commonDir, merged)) && mayGoOn());
        if (!isDeleted) continue;
        deleted++;
        record("branch.deleted", { implementationId: id });
        // The person can have removed the checkout without Octave.
        if (mayGoOn() && merged.cleanup !== "removed") {
          change(() => {
            store.completions.update(merged.id, { cleanup: "removed", cleanupIssue: null });
            return [{ type: "implementation.changed", implementation: toView(store.implementations.find(id)!) }];
          });
        }
      } catch (error) {
        if (!(error instanceof WorktreeError)) throw error;
        record("branch.delete-failed", { implementationId: id, reason: error.code });
      }
    }
    return deleted;
  }

  /** Cheap questions first. Most merges of a long history have no branch any more, and one look at a repository shows that for all of them. */
  async #candidates(now: number) {
    const { store } = this.#host;
    const isDue = store.cleanup.due("branches", now);
    const due = store.completions.merged().filter(({ projectId, mergedAt }) => isDue(projectId, mergedAt));
    const paths = new Map(store.implementations.all().map(({ id, repositoryPath }) => [id, repositoryPath]));
    const found: Merged[] = [];
    for (const [path, group] of Map.groupBy(due, ({ implementationId }) => paths.get(implementationId)!)) {
      const branches = await readBranches(path).catch(() => undefined);
      found.push(...group.filter((merged) => branches?.get(merged.sourceRef) === merged.source));
    }
    return found;
  }

  async #isLeftOver(merged: Merged) {
    const { store, implementations } = this.#host;
    const access = implementations.accessTo(store.implementations.find(merged.implementationId)!);
    if (!access || this.#isStartingPoint(merged)) return false;
    try {
      return await access.worktrees.isBranchLeftOver(access.key, merged, (commonDir) => isIntegrated(commonDir, merged));
    } catch (error) {
      if (error instanceof WorktreeError) return false;
      throw error;
    }
  }

  #isDue({ projectId, mergedAt }: Merged, now: number) {
    return this.#host.store.cleanup.due("branches", now)(projectId, mergedAt);
  }

  /** Another implementation that has no checkout yet still needs it to begin. */
  #isStartingPoint({ sourceRef }: Merged) {
    return this.#host.store.implementations.all().some(({ baseRef, branch }) => baseRef === sourceRef && branch === null);
  }
}
