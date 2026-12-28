import { designFlows, currentApproval, directionLetter, type DesignRevision, type DesignsChange, type DesignsSnapshot } from "@octave/contracts";
import { upsert } from "../upsert.ts";

export function applyDesignsChange(designs: DesignsSnapshot, change: DesignsChange): DesignsSnapshot {
  switch (change.type) {
    case "design.synced":
      return change.designs;
    case "design.added":
      return { ...designs, directions: change.direction ? upsert(designs.directions, change.direction) : designs.directions, revisions: upsert(designs.revisions, change.revision) };
    case "design.approved":
      return { ...designs, approvals: upsert(designs.approvals, change.approval) };
  }
}

export interface Direction {
  id: string;
  letter: string;
  /** Oldest first. There is always one. */
  revisions: DesignRevision[];
  /** The revision of another direction that it started from. */
  origin: DesignRevision | undefined;
}

/** The designs of one discussion, as people name them. */
export function designsOf(designs: DesignsSnapshot, discussionId: string) {
  const revisions = designs.revisions.filter((revision) => revision.discussionId === discussionId);
  const byDirection = Map.groupBy(revisions, ({ directionId }) => directionId);
  const directions = designs.directions
    .filter((direction) => byDirection.has(direction.id))
    .map(({ id, position }): Direction => {
      const own = byDirection.get(id)!.sort((a, b) => a.number - b.number);
      return { id, letter: directionLetter(position), revisions: own, origin: revisions.find((revision) => revision.id === own[0]!.parentId) };
    });
  const directionOf = (revision: DesignRevision) => directions.find(({ id }) => id === revision.directionId)!;
  return {
    ...designFlows(designs, discussionId),
    directions,
    directionOf,
    label: (revision: DesignRevision) => `${directionOf(revision).letter}${revision.number}`,
    /** The name the next revision of its direction will get. */
    nextLabel: (revision: DesignRevision) => `${directionOf(revision).letter}${directionOf(revision).revisions.at(-1)!.number + 1}`,
    find: (id: string | undefined) => revisions.find((revision) => revision.id === id),
    newest: revisions.at(-1),
    approvals: designs.approvals.filter((approval) => approval.discussionId === discussionId),
    approvedId: currentApproval(designs.approvals, discussionId)?.revisionId,
  };
}

export type Designs = ReturnType<typeof designsOf>;

/** What someone chose in the Studio. */
export interface Look {
  /** The next revision continues from here. Without a choice, that is the newest one. */
  revisionId?: string;
  screen?: "canvas" | "revision" | "paste" | undefined;
}

/** What the Studio shows for it. */
export function lookAt(designs: Designs, { revisionId, screen: wanted }: Look) {
  const chosen = designs.find(revisionId);
  const base = chosen ?? designs.newest;
  const screen = wanted === "paste" || !base ? wanted : (wanted ?? (designs.directions.length > 1 ? "canvas" : "revision"));
  // Several new directions open side by side. Until the person opens one of them, a message is about none in particular.
  const selected = screen === "revision" ? base : screen === "canvas" ? chosen : undefined;
  return { base, screen, selected };
}
