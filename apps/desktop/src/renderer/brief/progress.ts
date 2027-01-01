import { documentText, emptyBrief, planRows, type BriefRevision, type BriefType, type Implementation } from "@octave/contracts";
import type { WorkspaceData } from "../workspace-state.ts";
import { inPaneOrder } from "./lanes.ts";

export interface BriefProgress {
  /** Its place in the plan. A discussion with a single brief has no plan. */
  id?: string;
  type?: BriefType | undefined;
  requires?: string[];
  sessionId?: string | undefined;
  title: string;
  /** An approval alone changes nothing. Only an implementation that is not dropped ends the draft. */
  state: "Draft" | "Implementing" | "Merged";
}

type Source = Pick<WorkspaceData, "discussions" | "briefs" | "briefWork" | "implementations">;

const stateOf = (run: Implementation | undefined) => !run ? "Draft" : run.completion?.status === "merged" ? "Merged" : "Implementing";

/** Every brief of a discussion, in the order of the Briefs pane. */
export function briefProgress({ discussions, briefs, briefWork, implementations }: Source, discussionId: string): BriefProgress[] {
  const saved = briefs[discussionId] ?? emptyBrief;
  if (saved.plan) return inPaneOrder(planRows(saved.plan, discussionId, briefWork.revisions, implementations)).map(({ node, run }) => ({
    id: node.id, type: node.type, requires: node.requires, sessionId: run?.discussionId, title: node.title, state: stateOf(run),
  }));

  const revisions = briefWork.revisions.filter(revision => revision.discussionId === discussionId);
  const launched = revisions.flatMap(revision => {
    const run = implementations.findLast(({ isDropped, scope }) => !isDropped && scope.type === "brief" && scope.revisionId === revision.id);
    return run ? [{ revision, run }] : [];
  });
  const progress = launched.map(({ revision, run }): BriefProgress => ({ title: revision.title, state: stateOf(run) }));
  const title = discussions.find(({ id }) => id === discussionId)?.title ?? "";
  return hasUnplannedDraft(documentText(saved), saved.goal.trim(), revisions.at(-1), launched.at(-1)?.revision) ? [...progress, { title, state: "Draft" }] : progress;
}

/** The text of a single brief stays after its handoff. It is a draft again once it was approved again or has another goal. */
function hasUnplannedDraft(text: string, goal: string, latest: BriefRevision | undefined, launched: BriefRevision | undefined) {
  if (!launched) return text !== "";
  return latest !== launched || !launched.markdown.includes(goal);
}

export const openBriefs = (source: Source | undefined, discussionId: string) =>
  source ? briefProgress(source, discussionId).filter(({ state }) => state === "Draft").map(({ title }) => title) : [];
