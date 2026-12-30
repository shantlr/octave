import { branchNameOf, destinationOf, findTakenBranch, mainRef, type BaseBranch, type FeatureBranch, type ImplementationResults, type LaunchRequest, type Plan } from "@octave/contracts";

export interface BranchChoices {
  start?: string;
  destination?: string;
}

export function launchBranches(branches: BaseBranch[], configuredRef: string | null, choices: BranchChoices = {}) {
  // Resolve intent before looking up the ref. A missing choice must never become a different branch.
  const start = choices.start ?? configuredRef;
  const branch = branches.find((item) => start === null ? item.isCurrent : item.ref === start);
  const targets = branches.filter(({ canReceive }) => canReceive);
  const wanted = choices.destination ?? configuredRef ?? branch?.ref;
  const target = targets.find(({ ref }) => ref === wanted);
  return { branch, targets, target, missingRef: branches.length > 0 && !branch ? start : null };
}

/** Where a planned brief starts and merges. Nobody chooses that at a launch. */
export interface PlannedBranch {
  ref: string;
  /** Other than main. */
  isShared: boolean;
  /** The first Handoff makes it from main. */
  isNew: boolean;
  /** The only one that has the shared branch. */
  repositoryId: string | undefined;
}

export function plannedBranch(plan: Plan, feature: FeatureBranch | undefined): PlannedBranch {
  const ref = destinationOf(plan, feature);
  const isShared = ref !== mainRef;
  return { ref, isShared, isNew: isShared && !feature && plan.destination?.kind === "new", repositoryId: isShared ? feature?.repositoryId ?? plan.destination?.repositoryId : undefined };
}

/** The start of a brief on a shared branch, or why it cannot start there. */
export function sharedStart({ ref, isNew }: PlannedBranch, branches: BaseBranch[]): { base: BaseBranch; launch: Pick<LaunchRequest, "baseRef" | "base" | "targetRef"> } | { problem: string } {
  const name = branchNameOf(ref);
  if (isNew && findTakenBranch(name, branches.map((branch) => branch.name)) !== undefined) return { problem: `${name} already exists. Use it or enter another name under Plan destination.` };
  const base = branches.find((branch) => branch.ref === (isNew ? mainRef : ref) && (isNew || branch.canReceive));
  if (!base) return { problem: `The local branch ${isNew ? "main" : name} is not available.` };
  return { base, launch: { baseRef: ref, base: base.commit, targetRef: ref } };
}

export type Look = ImplementationResults["implementation.look"];

/** Each focus refresh supersedes earlier lookups, even for the same repository. */
export function baseRequests(look: () => Promise<Look>, receive: (result: Look) => void) {
  let latest = 0;
  return {
    async refresh() {
      const request = ++latest;
      const found = await look().catch((): Look => ({ status: "rejected", reason: "failed" }));
      if (request === latest) receive(found);
    },
    cancel() {
      latest++;
    },
  };
}
