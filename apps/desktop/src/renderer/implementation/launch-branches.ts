import type { BaseBranch, ImplementationResults } from "@octave/contracts";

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
