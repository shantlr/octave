import type { DesignRevision } from "@octave/contracts";
import type { Designs } from "./studio-state.ts";

/** Where a design of a screen came from, as its history says it. */
export function relationOf(designs: Designs, revision: DesignRevision) {
  const parent = designs.find(revision.parentId ?? undefined);
  if (parent) return `${parent.directionId === revision.directionId ? "Revision of" : "Alternative from"} ${designs.label(parent)}`;
  const next = designs.directionOf(revision).revisions.find(({ number }) => number > revision.number);
  return next ? `Earlier revision of ${designs.label(next)}` : "Alternative";
}

/** In how many flows a screen stands. */
export function sharedText(count: number) {
  return count < 2 ? undefined : count === 2 ? "In both flows" : `In ${count} flows`;
}
