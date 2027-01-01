import { outlineOf, type BriefType, type Implementation } from "@octave/contracts";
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

type Source = Pick<WorkspaceData, "discussions" | "briefs" | "briefWork" | "implementations" | "details" | "outlines">;

const stateOf = (run: Implementation | undefined) => !run ? "Draft" : run.completion?.status === "merged" ? "Merged" : "Implementing";

/** The details have the latest words of the person, even before they are saved. */
function outlineIn({ briefs, briefWork, details, outlines }: Source, discussionId: string) {
  if (details && !details.includes(discussionId)) return outlines?.[discussionId];
  return outlineOf(briefs[discussionId], briefWork.revisions.filter((revision) => revision.discussionId === discussionId));
}

/** Every brief of a discussion, in the order of the Briefs pane. */
export function briefProgress(source: Source, discussionId: string): BriefProgress[] {
  const { discussions, implementations } = source;
  const outline = outlineIn(source, discussionId);
  if (!outline) return [];
  const runOf = (...revisionIds: string[]) => implementations.findLast(({ isDropped, scope }) => !isDropped && scope.type === "brief" && revisionIds.includes(scope.revisionId));
  if (outline.outcomes) return inPaneOrder(outline.outcomes.map((node) => ({ node, run: runOf(...node.revisionIds) }))).map(({ node, run }) => ({
    id: node.id, type: node.type, requires: node.requires, sessionId: run?.discussionId, title: node.title, state: stateOf(run),
  }));

  const launched = outline.revisions.flatMap((revision) => {
    const run = runOf(revision.id);
    return run ? [{ revision, run }] : [];
  });
  const progress = launched.map(({ revision, run }): BriefProgress => ({ title: revision.title, state: stateOf(run) }));
  const title = discussions.find(({ id }) => id === discussionId)?.title ?? "";
  // The text of a single brief stays after its handoff. It is a draft again once it was approved again or has another goal.
  const last = launched.at(-1)?.revision;
  const isDraft = last ? outline.revisions.at(-1) !== last || !outline.hasApprovedGoal : outline.hasText;
  return isDraft ? [...progress, { title, state: "Draft" }] : progress;
}

/** Whether some brief of the plan waits for another one. Also known for a discussion that nobody opened. */
export const hasDependencies = ({ briefs, outlines }: Source, discussionId: string) =>
  (briefs[discussionId]?.plan ?? outlines?.[discussionId])?.outcomes?.some(({ requires }) => requires.length > 0) === true;

export const openBriefs = (source: Source | undefined, discussionId: string) =>
  source ? briefProgress(source, discussionId).filter(({ state }) => state === "Draft").map(({ title }) => title) : [];
