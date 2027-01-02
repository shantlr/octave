import { emptyBrief, newOutcomeId, planRows, withBrief, type Brief, type BriefChange, type BriefWork } from "@octave/contracts";
import { designsOf } from "../studio/studio-state.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { upsert } from "../upsert.ts";

export function applyBriefChange(work: BriefWork, change: Exclude<BriefChange, { type: "brief.outlined" | "brief.replaced" }>): BriefWork {
  switch (change.type) {
    case "brief.approved":
      return { ...work, revisions: [...work.revisions, change.revision] };
    case "brief.changed":
      return { ...work, updates: upsert(work.updates, change.update) };
    case "brief.draft-changed":
      return { ...work, drafts: upsert(work.drafts, change.draft) };
  }
}

/** One brief goes into its discussion the same way as in the core, which answers later than the person types. */
export function withOwnBrief({ briefs, briefWork, designs, discussions, implementations }: Pick<WorkspaceData, "briefs" | "briefWork" | "designs" | "discussions" | "implementations">, discussionId: string, brief: Brief): Brief {
  if (brief.plan) return brief;
  const saved = briefs[discussionId] ?? emptyBrief;
  const { current } = saved.plan ?? {};
  const isOpen = current !== undefined && planRows(saved.plan!, discussionId, briefWork.revisions, implementations).some(({ node, run }) => node.id === current && !run);
  const known = brief.artifacts.find(({ kind }) => kind === "outcome")?.id ?? (isOpen ? current : undefined);
  if (known !== undefined) return withBrief(saved, brief, known);
  const taken = new Set(saved.plan?.outcomes.flatMap(({ mockups }) => mockups));
  return withBrief(saved, brief, newOutcomeId(saved.plan, briefWork.revisions.filter((revision) => revision.discussionId === discussionId)), {
    title: discussions.find(({ id }) => id === discussionId)?.title ?? "",
    mockups: [...new Set(designsOf(designs, discussionId).approved.map(({ directionId }) => directionId))].filter((id) => !taken.has(id)),
  });
}

/** What a discussion has: its last request, its last suggestions, which a failed request leaves alone, and what was approved. */
export function briefWorkOf({ drafts, revisions, updates }: BriefWork, discussionId: string) {
  const own = drafts.filter((draft) => draft.discussionId === discussionId);
  return {
    latest: own.at(-1),
    suggested: own.findLast(({ proposal }) => proposal !== null),
    revisions: revisions.filter((revision) => revision.discussionId === discussionId),
    updates: updates.filter((update) => update.discussionId === discussionId),
  };
}
