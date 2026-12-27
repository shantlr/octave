import { currentApproval, directionLetter, fencedHtml, type DesignRevision, type DesignsChange, type DesignsSnapshot, type WorkspaceSnapshot } from "@octave/contracts";
import { upsert } from "../workspace-state.ts";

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
    directions,
    directionOf,
    label: (revision: DesignRevision) => `${directionOf(revision).letter}${revision.number}`,
    /** The name the next revision of its direction will get. */
    nextLabel: (revision: DesignRevision) => `${directionOf(revision).letter}${directionOf(revision).revisions.at(-1)!.number + 1}`,
    find: (id: string | undefined) => revisions.find((revision) => revision.id === id),
    ofBlock: (entryId: string, block: number) => revisions.find(({ source }) => source.kind === "reply" && source.entryId === entryId && source.block === block),
    newest: revisions.at(-1),
    approvals: designs.approvals.filter((approval) => approval.discussionId === discussionId),
    approvedId: currentApproval(designs.approvals, discussionId)?.revisionId,
  };
}

export type Designs = ReturnType<typeof designsOf>;

/**
 * The agent can only know which page is meant when it is the last one it wrote. Any other goes along with the message.
 * Another agent does not know it either, because it starts with a shortened history. `backendId` is the one that gets the message.
 */
export function isKnownToAgent(revision: DesignRevision, designs: Designs, { entries, runs }: Pick<WorkspaceSnapshot, "entries" | "runs">, backendId: string | undefined) {
  let written: DesignRevision | undefined = revision;
  while (written?.source.kind === "branch") written = designs.find(written.parentId ?? undefined);
  if (written?.source.kind !== "reply") return false;
  const { entryId } = written.source;
  const last = entries.findLast((entry) => entry.discussionId === revision.discussionId && entry.role === "agent" && fencedHtml(entry.text).length > 0);
  if (last?.id !== entryId || fencedHtml(last.text).length !== 1) return false;
  const own = runs.filter(({ discussionId }) => discussionId === revision.discussionId);
  const since = own.slice(own.findIndex(({ id }) => id === last.runId));
  return since.every(({ agent }) => agent.backendId === backendId);
}
