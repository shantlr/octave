import { experimentProblem, type Brief, type FeatureBranch, type Plan } from "@octave/contracts";
import { explainBrief, needsDestination, type PlanRow } from "../brief/plan-words.ts";

/** Why a brief of a plan cannot be handed off. Open questions have a notice of their own. */
export function explainOutcome(row: PlanRow, rows: PlanRow[], plan: Plan, feature: FeatureBranch | undefined, brief: Brief | undefined) {
  const { node, run, blocked } = row;
  if (run) return "This brief was started already.";
  if (blocked) return explainBrief(row, rows, plan, feature);
  if (needsDestination(plan, feature)) return "Choose the shared branch under Plan destination first.";
  if (feature?.merge?.status === "merging") return "The shared branch is on its way into main. Try again in a moment.";
  if (!brief) return "A section of this brief is too long. Shorten it first.";
  if (!brief.goal.trim()) return "Add a goal to this brief first.";
  return (node.type === "experiment" && experimentProblem(node.document)) || undefined;
}
