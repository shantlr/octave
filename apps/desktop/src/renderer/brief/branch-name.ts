import { branchNameOf, findTakenBranch, isBranchName, mainRef, type BaseBranch } from "@octave/contracts";

/** Why a new shared branch cannot have this name. Undefined when it can. */
export function findNameProblem(name: string, branches: Pick<BaseBranch, "name">[]) {
  if (!isBranchName(name)) return "Enter a valid branch name.";
  const taken = findTakenBranch(name, branches.map((branch) => branch.name));
  if (taken === undefined) return branches.some((branch) => branch.name === branchNameOf(mainRef)) ? undefined : "This repository has no local branch main to start from.";
  return taken === name ? "Already exists. Use existing or choose another name." : `Git cannot keep it beside ${taken}. Choose another name.`;
}

/** For a plan without a suggestion of the agent. */
export function suggestName(title: string) {
  const words = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]/g, "").trim().split(/[\s-]+/).filter(Boolean).slice(0, 4);
  return `feature/${words.join("-") || "work"}`;
}
