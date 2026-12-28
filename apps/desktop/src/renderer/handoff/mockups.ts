import type { Brief, DecisionRecord, DesignRevision } from "@octave/contracts";
import type { Designs } from "../studio/studio-state.ts";

/** The designs that the work is about by its own words. What was ruled out or put off names designs that nobody wants now. */
export function mentionedDesigns(designs: Designs, brief: Pick<Brief, "goal" | "openQuestions" | "acceptanceChecks">, decisions: Pick<DecisionRecord, "text">[]) {
  const words = new Set([brief.goal, brief.openQuestions, brief.acceptanceChecks, ...decisions.map(({ text }) => text)].join("\n").match(/(?<![\p{L}\p{N}_-])[A-Z]+\d+(?![\p{L}\p{N}_-])/gu));
  return designs.directions.flatMap(({ revisions }) => revisions).filter((revision) => words.has(designs.label(revision)));
}

/** What Handoff reminds of: the designs that the brief names, or else the one of each screen. */
export function designsToOffer(designs: Designs, brief: Parameters<typeof mentionedDesigns>[1], decisions: Parameters<typeof mentionedDesigns>[2]): { isMentioned: boolean; revisions: DesignRevision[] } {
  const mentioned = mentionedDesigns(designs, brief, decisions);
  if (mentioned.length > 0) return { isMentioned: true, revisions: mentioned };
  return { isMentioned: false, revisions: [...new Set(designs.flows.flatMap(({ steps }) => steps.map(({ current }) => current)))] };
}

const list = new Intl.ListFormat("en", { type: "conjunction" });

export function noticeTitle({ included, missing, isMentioned }: { included: string[]; missing: string[]; isMentioned: boolean }) {
  if (included.length > 0) return `✓ ${list.format(included)} will be included${missing.length > 0 ? `, but ${list.format(missing)} won’t be sent` : ""}`;
  if (isMentioned) return `${list.format(missing)} ${missing.length === 1 ? "is" : "are"} mentioned in the brief but won’t be sent`;
  return missing.length === 1 ? `${missing[0]} isn’t approved and won’t be sent` : `None of the ${missing.length} mockups in Studio will be sent`;
}

export const summaryOf = (count: number) => (count === 0 ? "Brief only" : `Brief + ${count} ${count === 1 ? "mockup" : "mockups"}`);
