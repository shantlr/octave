import type { BriefChange, BriefWork } from "@octave/contracts";
import { upsert } from "../upsert.ts";

export function applyBriefChange(work: BriefWork, change: Exclude<BriefChange, { type: "brief.outlined" }>): BriefWork {
  switch (change.type) {
    case "brief.approved":
      return { ...work, revisions: [...work.revisions, change.revision] };
    case "brief.changed":
      return { ...work, updates: upsert(work.updates, change.update) };
    case "brief.draft-changed":
      return { ...work, drafts: upsert(work.drafts, change.draft) };
  }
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
