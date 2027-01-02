import { designReference, emptyBrief, experimentProblem, readDocument, renderBrief, type Brief, type BriefRevision, type DecisionRecord, type Discussion, type FeatureBranch, type Outcome, type Plan, type Project } from "@octave/contracts";
import { explainBrief, needsDestination, type PlanRow } from "../brief/plan-words.ts";
import type { Designs } from "../studio/studio-state.ts";
import { isUnchanged } from "./unchanged.ts";

interface Source {
  discussion: Discussion;
  projects: Project[];
  decisions: DecisionRecord[];
  saved: Brief;
  node: Outcome;
  designs: Designs;
}

/** One brief of a plan as an approval would freeze it now, with the approved mockups that are linked to it. `brief` is undefined when it is too long to read. */
export function plannedBrief({ discussion, projects, decisions, saved, node, designs }: Source) {
  const pages = designs.approved.filter((page) => node.mockups.includes(page.directionId));
  const brief = readDocument({
    ...emptyBrief, agentVersion: saved.agentVersion, excludedDecisionIds: decisions.filter(({ discussionId }) => discussionId === discussion.id).map(({ id }) => id),
    artifacts: [{ id: node.id, label: node.title, kind: "outcome", revision: null }, ...pages.map((page) => designReference(page, designs.label(page)))],
  }, node.document);
  return { pages, brief, markdown: brief ? renderBrief({ discussion, projects, decisions, brief }) : undefined };
}

/** The approved version, while the brief is exactly as it was then. Any change of it in the plan needs a new approval, because a launch compares the versions. */
export function readyOutcome(revisions: BriefRevision[], plan: Plan, agentVersion: number, node: Outcome, { markdown, pages }: Pick<ReturnType<typeof plannedBrief>, "markdown" | "pages">) {
  const version = `version-${plan.history?.[node.id]?.version ?? agentVersion}`;
  return revisions.findLast((revision) => markdown !== undefined && revision.artifacts.some((ref) => ref.kind === "outcome" && ref.id === node.id && ref.revision === version) && isUnchanged(revision, markdown, pages));
}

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
