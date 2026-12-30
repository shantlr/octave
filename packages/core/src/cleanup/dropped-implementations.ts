import type { WorkspaceChange } from "@octave/contracts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import { discardedIssue, type Implementations } from "../implementations/implementations.ts";
import { toView, type StoredImplementation } from "../implementations/store.ts";
import type { Store } from "../store.ts";
import { WorktreeError } from "../worktrees/index.ts";

interface Host {
  store: Store;
  record: RecordDiagnostic;
  implementations: Implementations;
  change: (work: () => WorkspaceChange[]) => void;
}

/**
 * Deletes the worktrees and branches of dropped implementations for good, some time after their discussion was closed. Starts from
 * the records of Octave, like the cleanup of merged branches. What was merged belongs to that one, also when it was dropped later.
 */
export class DroppedImplementations {
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  /** Those on this Mac that a cleanup would work on now. One can still stay for a while, such as while a program works in its worktree. */
  count(now: number) {
    return this.#candidates(now).length;
  }

  /** Returns how many are gone completely. `mayGoOn` is asked before each step. */
  async clean(now: number, mayGoOn: () => boolean) {
    const { implementations, record } = this.#host;
    let deleted = 0;
    for (const { id } of this.#candidates(now)) {
      if (!mayGoOn()) break;
      const access = implementations.accessTo(this.#host.store.implementations.find(id)!);
      if (!access) continue;
      // Asked again right before each step, because the person can reopen the discussion or take the work up again meanwhile.
      const isDue = () => mayGoOn() && this.isDue(this.#host.store.implementations.find(id)!, now);
      try {
        const isGone = await access.worktrees.discard(access.key, { mayRemove: isDue, mayDeleteBranch: () => isDue() && !this.#isBranchNeeded(this.#host.store.implementations.find(id)!) });
        if (!isGone) continue;
        deleted++;
        record("dropped.deleted", { implementationId: id });
        // Otherwise the next start finds it out.
        if (mayGoOn()) this.tell(id);
      } catch (error) {
        if (!(error instanceof WorktreeError)) throw error;
        // One that cannot go now does not hold up the others. The next cleanup tries it again.
        record("dropped.delete-failed", { implementationId: id, reason: error.blockers[0]?.code ?? error.code });
      }
    }
    return deleted;
  }

  #candidates(now: number) {
    const { store, implementations } = this.#host;
    if (!store.cleanup.includesDropped()) return [];
    return store.implementations.all().filter((implementation) => {
      if (!this.isDue(implementation, now)) return false;
      const access = implementations.accessTo(implementation);
      const left = access?.worktrees.leftOf(access.key) ?? "nothing";
      return left === "checkout" || (left === "branch" && !this.#isBranchNeeded(implementation));
    });
  }

  /** Also for one on a runner. */
  isDue({ discussionId, isDropped, completion }: StoredImplementation, now: number) {
    const { store, implementations } = this.#host;
    if (!isDropped || completion || !store.cleanup.includesDropped() || implementations.isBusy(discussionId)) return false;
    const { homeProjectId, closedAt } = store.findDiscussion(discussionId)!;
    return store.cleanup.due("branches", now)(homeProjectId, closedAt);
  }

  /** Other work starts from it or goes into it, or a plan shares it. */
  #isBranchNeeded({ id, branch }: StoredImplementation) {
    // Its checkout was never finished, so nobody else has seen the branch.
    if (branch === null) return false;
    const { store } = this.#host;
    const ref = `refs/heads/${branch}`;
    const isOver = ({ discussionId, isDropped, completion }: StoredImplementation) => completion?.status === "merged" || (isDropped && store.findDiscussion(discussionId)!.closedAt !== null);
    return (
      store.implementations.all().some((other) => other.id !== id && (other.baseRef === ref || other.targetRef === ref) && !isOver(other)) ||
      [...store.features.snapshot(), ...store.features.unfinished()].some((feature) => feature.ref === ref) ||
      Object.values(store.briefs.briefs()).some(({ plan }) => plan && `refs/heads/${plan.branch}` === ref)
    );
  }

  /** So the discussion says it when it is opened again. */
  tell(id: string) {
    const { store, change } = this.#host;
    change(() => {
      const implementation = store.implementations.find(id)!;
      store.implementations.update(id, { issue: discardedIssue, ...(implementation.status !== "started" && { status: "blocked" }) });
      return [{ type: "implementation.changed", implementation: toView(store.implementations.find(id)!) }];
    });
  }
}
