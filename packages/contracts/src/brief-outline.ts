import { briefSections, emptyBrief, type Brief, type BriefOutline, type BriefRevision } from "./brief.ts";
import { isOfOutcome } from "./plan.ts";

/** What `BriefOutline` keeps of the briefs of one discussion. The core reads the same from its tables. */
export function outlineOf(brief: Brief | undefined, revisions: readonly BriefRevision[]): BriefOutline {
  const saved = brief ?? emptyBrief;
  const plan = saved.plan;
  return {
    ...(plan && {
      outcomes: plan.outcomes.map(({ id, type, title, requires }) => ({ id, ...(type && { type }), title, requires, revisionIds: revisions.filter((revision) => isOfOutcome(plan, id, revision)).map((revision) => revision.id) })),
    }),
    revisions: revisions.map(({ id, title }) => ({ id, title })),
    hasText: briefSections.some((section) => saved[section].trim() !== ""),
    hasApprovedGoal: revisions.at(-1)?.markdown.includes(saved.goal.trim()) ?? false,
  };
}
