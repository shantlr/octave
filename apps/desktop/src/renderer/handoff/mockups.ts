import type { Brief, DecisionRecord, DesignRevision, Outcome, planRows } from "@octave/contracts";
import type { Designs } from "../studio/studio-state.ts";

/** One mockup, and whether it goes along with the brief. */
export interface OfferedMockup {
  revision: DesignRevision;
  isIncluded: boolean;
}

/** The labels, such as A1, that the work uses in its own words. What was ruled out or put off names mockups that nobody wants now. */
function namedIn(brief: Pick<Brief, "goal" | "openQuestions" | "acceptanceChecks">, decisions: Pick<DecisionRecord, "text">[]) {
  return new Set([brief.goal, brief.openQuestions, brief.acceptanceChecks, ...decisions.map(({ text }) => text)].join("\n").match(/(?<![\p{L}\p{N}_-])[A-Z]+\d+(?![\p{L}\p{N}_-])/gu));
}

/** Context pages only picture the flow, so none of them goes along or is missing. */
const screensOf = (designs: Designs) => {
  const inOrder = new Set(designs.flows.flatMap(({ steps }) => steps.map(({ id }) => id)));
  return [...inOrder].flatMap((id) => {
    const screen = designs.proposals.find((screen) => screen.id === id);
    return screen ? [{ ...screen, options: screen.options.filter((revision) => !designs.isContext(revision)) }] : [];
  });
};

/**
 * For the only open brief: each screen of the discussion, with its approved mockup. Without one, those that the brief names stay behind,
 * or else the version that goes on. What was set aside is not missed.
 */
export function mockupsOfDiscussion(designs: Designs, brief: Parameters<typeof namedIn>[0], decisions: Parameters<typeof namedIn>[1]): OfferedMockup[] {
  const named = namedIn(brief, decisions);
  return screensOf(designs).flatMap(({ approved, options, current }): OfferedMockup[] => {
    if (approved) return [{ revision: approved, isIncluded: true }];
    const mentioned = options.filter((revision) => named.has(designs.label(revision)));
    const latest = current.isSetAside ? options.findLast(({ isSetAside }) => !isSetAside) : current;
    return (mentioned.length > 0 ? mentioned : latest ? [latest] : []).map((revision) => ({ revision, isIncluded: false }));
  });
}

/** With several open briefs: only the mockups that are linked to it. */
export function mockupsOfOutcome(designs: Designs, directionIds: readonly string[]): OfferedMockup[] {
  return screensOf(designs).flatMap(({ approved, options }): OfferedMockup[] => {
    const linked = options.filter(({ directionId }) => directionIds.includes(directionId));
    if (approved && linked.includes(approved)) return [{ revision: approved, isIncluded: true }];
    return [...Map.groupBy(linked, ({ directionId }) => directionId).values()].map((versions) => ({ revision: versions.findLast(({ isSetAside }) => !isSetAside) ?? versions.at(-1)!, isIncluded: false }));
  });
}

interface BriefSource {
  node: Outcome;
  brief: Parameters<typeof namedIn>[0];
  decisions: Parameters<typeof namedIn>[1];
  rows: ReturnType<typeof planRows>;
}

/** An approval joins the only open brief, so that one can take every mockup that no other brief has. */
export function mockupsOfBrief(designs: Designs, { node, brief, decisions, rows }: BriefSource) {
  if (rows.some((row) => row.node.id !== node.id && !row.run)) return mockupsOfOutcome(designs, node.mockups);
  const taken = new Set(rows.flatMap((row) => (row.node.id === node.id ? [] : row.node.mockups)));
  return mockupsOfDiscussion(designs, brief, decisions).filter(({ revision: { directionId }, isIncluded }) => node.mockups.includes(directionId) || (!isIncluded && !taken.has(directionId)));
}

const list = new Intl.ListFormat("en", { type: "conjunction" });

/** Empty while there is nothing to say: everything was approved before. */
export function mockupHeading({ included, missing, isApprovedHere }: { included: string[]; missing: string[]; isApprovedHere: boolean }) {
  if (missing.length === 0) return isApprovedHere ? `${list.format(included)} will be included` : "";
  if (included.length > 0) return `${list.format(included)} will be included, but ${list.format(missing)} won’t be sent`;
  return `${list.format(missing)} ${missing.length === 1 ? "isn’t" : "aren’t"} approved and won’t be sent`;
}
