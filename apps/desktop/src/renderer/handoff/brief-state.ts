import type { BriefChange, BriefWork } from "@octave/contracts";

export function applyBriefChange({ drafts, revisions }: BriefWork, change: BriefChange): BriefWork {
  if (change.type === "brief.approved") return { drafts, revisions: [...revisions, change.revision] };
  const { draft } = change;
  const isKnown = drafts.some(({ id }) => id === draft.id);
  return { revisions, drafts: isKnown ? drafts.map((other) => (other.id === draft.id ? draft : other)) : [...drafts, draft] };
}

/** What a discussion has: its last request, its last suggestions, which a failed request leaves alone, and what was approved. */
export function briefWorkOf({ drafts, revisions }: BriefWork, discussionId: string) {
  const own = drafts.filter((draft) => draft.discussionId === discussionId);
  return { latest: own.at(-1), suggested: own.findLast(({ proposal }) => proposal !== null), revisions: revisions.filter((revision) => revision.discussionId === discussionId) };
}
