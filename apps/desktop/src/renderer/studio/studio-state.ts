import { designFlows, currentApproval, directionLetter, type DesignRevision, type DesignsChange, type DesignsSnapshot, type DiscussionDesigns } from "@octave/contracts";
import { versionsOf, type MapModel } from "./map/map-model.ts";
import { upsert } from "../upsert.ts";

export function applyDesignsChange(designs: DesignsSnapshot, change: DesignsChange): DesignsSnapshot {
  switch (change.type) {
    case "design.synced":
      return replaceDesigns(designs, new Set([change.discussionId]), change.designs);
    case "design.added":
      return { ...designs, directions: change.direction ? upsert(designs.directions, change.direction) : designs.directions, revisions: upsert(designs.revisions, change.revision), reviewed: [...(designs.reviewed ?? []).filter(({ revisionId }) => revisionId !== change.reviewed.revisionId), change.reviewed] };
    case "design.approved":
      return { ...designs, approvals: upsert(designs.approvals, change.approval) };
  }
}

/** What belongs to some discussions. A few rows only know their mockup. */
function designsWhere(designs: DiscussionDesigns, isWanted: (discussionId: string) => boolean) {
  const wanted = (item: { discussionId: string }) => isWanted(item.discussionId);
  const pick = <Value,>(values: Record<string, Value> = {}) => Object.fromEntries(Object.entries(values).filter(([id]) => isWanted(id)));
  const [directions, revisions] = [designs.directions.filter(wanted), designs.revisions.filter(wanted)];
  const [directionIds, revisionIds] = [directions, revisions].map((items) => new Set(items.map(({ id }) => id))) as [Set<string>, Set<string>];
  const isKnown = ({ revisionId }: { revisionId: string }) => revisionIds.has(revisionId);
  return {
    directions,
    revisions,
    approvals: designs.approvals.filter(wanted),
    commits: (designs.commits ?? []).filter(isKnown),
    replyDesigns: (designs.replyDesigns ?? []).filter(isKnown),
    reviewed: (designs.reviewed ?? []).filter(({ directionId }) => directionIds.has(directionId)),
    answered: (designs.answered ?? []).filter(wanted),
    maps: pick(designs.maps),
    invalidStudioPaths: pick(designs.invalidStudioPaths),
  };
}

/** Everything of these discussions anew. What belongs to the others stays as it is. */
export function replaceDesigns(designs: DesignsSnapshot, discussionIds: ReadonlySet<string>, from: DiscussionDesigns): DesignsSnapshot {
  const [others, own] = [designsWhere(designs, (id) => !discussionIds.has(id)), designsWhere(from, (id) => discussionIds.has(id))];
  return {
    ...designs,
    directions: [...others.directions, ...own.directions],
    revisions: [...others.revisions, ...own.revisions],
    approvals: [...others.approvals, ...own.approvals],
    commits: [...others.commits, ...own.commits],
    replyDesigns: [...others.replyDesigns, ...own.replyDesigns],
    reviewed: [...others.reviewed, ...own.reviewed],
    answered: [...others.answered, ...own.answered],
    maps: { ...others.maps, ...own.maps },
    invalidStudioPaths: { ...others.invalidStudioPaths, ...own.invalidStudioPaths },
  };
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
    /** Screens of the feature that have no page yet. */
    planned: designs.maps?.[discussionId]?.planned ?? [],
    reviewed: designs.reviewed ?? [],
    /** The words of questions that were answered with a message. */
    answered: new Set((designs.answered ?? []).filter((answer) => answer.discussionId === discussionId).map(({ question }) => question)),
    questionPane: designs.questionPane,
    approvals: designs.approvals.filter((approval) => approval.discussionId === discussionId),
    approvedId: currentApproval(designs.approvals, discussionId)?.revisionId,
  };
}

export type Designs = ReturnType<typeof designsOf>;

/** What someone chose in the Studio. */
export interface Look {
  /** The next revision continues from here. Without a choice, that is the newest one. */
  revisionId?: string;
  screen?: "map" | "revision" | "paste" | undefined;
}

/** One mockup alone is easier to look at than on a map. */
export const hasMap = (designs: Designs) => designs.directions.length > 1 || designs.planned.length > 0;

/** What the Studio shows for it. */
export function lookAt(designs: Designs, { revisionId, screen: wanted, focus }: Look & { focus?: Focus | undefined }, model: MapModel) {
  const base = designs.find(revisionId) ?? designs.newest;
  const screen = wanted === "paste" || (!base && designs.planned.length === 0) ? wanted : wanted === "revision" && base ? wanted : wanted === "map" || hasMap(designs) ? "map" : "revision";
  // On the map, a message is about the screen that someone moved close to, and otherwise about none in particular.
  const selected = screen === "revision" ? base : screen === "map" ? focusedVersion(model, focus) : undefined;
  return { base, screen, selected };
}

/** A screen that someone moved close to. */
export interface Focus {
  screenId: string;
  /** One of its versions. Without it, the one that goes on. */
  revisionId?: string | undefined;
}

export function focusedVersion(model: MapModel, focus: Focus | undefined) {
  const screen = model.find(focus?.screenId);
  return screen && (versionsOf(screen).find(({ id }) => id === focus?.revisionId) ?? screen.main);
}
