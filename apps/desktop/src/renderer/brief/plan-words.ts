import { branchNameOf, emptyBrief, mainRef, planRows, readDocument, type FeatureBranch, type Plan } from "@octave/contracts";
import { describeStatus } from "../implementation/words.ts";

export type PlanRow = ReturnType<typeof planRows>[number];

/** All briefs share a branch other than main. */
export const isShared = (plan: Plan) => plan.branch !== branchNameOf(mainRef);
/** The agent has suggested a name that nobody has confirmed. */
export const needsDestination = (plan: Plan, feature: FeatureBranch | undefined) => isShared(plan) && !feature && !plan.destination;

const numbers = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const allBriefs = (count: number) => (count === 1 ? "the brief" : count === 2 ? "both briefs" : `all ${numbers[count] ?? count} briefs`);
export const countDrafts = (count: number) => `${count} ${count === 1 ? "draft" : "drafts"}`;

const isInMain = ({ run }: PlanRow, feature: FeatureBranch | undefined) => feature?.merge?.status === "merged" || run?.completion?.targetRef === mainRef;

/** The word below a brief in the list. */
export function labelOf(row: PlanRow, feature: FeatureBranch | undefined) {
  const { node, run, blocked, waitingFor } = row;
  if (node.type === "experiment") return !run ? "Not started" : run.scope.experiment?.shares.length ? "Findings shared" : describeStatus(run) ?? "Running";
  if (run?.completion?.status === "merged") return isInMain(row, feature) ? "Merged into main" : "Merged in feature branch";
  if (run) return describeStatus(run) ?? "Running";
  if (blocked) return `Waiting for ${waitingFor.length}`;
  return node.document.trim() && readDocument(emptyBrief, node.document)?.openQuestions === "" ? "Ready for Handoff" : "Draft";
}

/** Where the work of a brief is, or where it will go. */
export function explainBrief(row: PlanRow, rows: PlanRow[], plan: Plan, feature: FeatureBranch | undefined) {
  const { run, blocked, waitingFor } = row;
  const { branch, destination } = plan;
  if (run?.completion?.status === "merged") {
    if (!isInMain(row, feature)) return `Merged into ${branch}.`;
    return run.completion.targetRef === mainRef ? "Merged into main." : `Merged into main via ${branch}.`;
  }
  if (row.node.type === "experiment" && !blocked) return run ? run.scope.experiment?.shares.length ? "Findings sent to Discussion." : "Experiment in progress." : "Starts in a separate worktree. Delivery requires a separate Handoff.";
  if (run) {
    const state = describeStatus(run);
    return state ? `Implementation: ${state}. Open its session to see more.` : "Implementation running in its own worktree.";
  }
  if (blocked) {
    if (waitingFor.some(id => rows.some(item => item.node.id === id && item.node.type === "experiment"))) return "Waiting for findings in Discussion.";
    const names = waitingFor.map((id) => rows.find(({ node }) => node.id === id)!.node.title);
    return `Waiting for ${new Intl.ListFormat("en").format(names)} to merge into ${needsDestination(plan, feature) ? "the shared branch" : branch}.`;
  }
  if (needsDestination(plan, feature)) return `Choose a branch for ${allBriefs(rows.length)}.`;
  if (feature?.merge?.status === "merged") return "Still a draft. Your next Handoff starts from main.";
  if (isShared(plan) && !feature) return destination?.kind === "new" ? `First Handoff creates ${branch} from main.` : `First Handoff uses the existing branch ${branch}.`;
  return `Starts from and merges into ${branch}.`;
}
