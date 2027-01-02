import { emptyBrief, type BriefRevision, type DesignRevision, type DesignsSnapshot } from "@octave/contracts";
import { expect, test } from "vitest";
import { mockupHeading, mockupsOfDiscussion, mockupsOfOutcome } from "../src/renderer/handoff/mockups.ts";
import { isUnchanged } from "../src/renderer/handoff/unchanged.ts";
import { designsOf } from "../src/renderer/studio/studio-state.ts";

const page = (directionId: string, number: number, more: Partial<DesignRevision> = {}): DesignRevision => ({ id: `${directionId}${number}`, directionId, discussionId: "d", number, parentId: null, title: directionId, source: { kind: "paste" }, createdAt: "", ...more });

/** Directions become A, B and so on, in this order. */
function designs(revisions: DesignRevision[], approved: string[] = []) {
  const snapshot: DesignsSnapshot = {
    directions: [...new Set(revisions.map(({ directionId }) => directionId))].map((id, position) => ({ id, discussionId: "d", position })),
    revisions, paneWidth: 620,
    approvals: approved.map((revisionId) => ({ id: `approve-${revisionId}`, discussionId: "d", revisionId, afterRunId: null, createdAt: "" })),
  };
  return designsOf(snapshot, "d");
}
const ofDiscussion = (all: ReturnType<typeof designs>, goal = "") => mockupsOfDiscussion(all, { ...emptyBrief, goal }, []).map(({ revision, isIncluded }) => [all.label(revision), isIncluded]);
const ofOutcome = (all: ReturnType<typeof designs>, ...linked: string[]) => mockupsOfOutcome(all, linked).map(({ revision, isIncluded }) => [all.label(revision), isIncluded]);

test("a single brief names every mockup, and says which ones are approved", () => {
  expect(ofDiscussion(designs([]))).toEqual([]);
  expect(ofDiscussion(designs([page("table", 1), page("table", 2), page("cards", 1)], ["cards1"]))).toEqual([["A2", false], ["B1", true]]);
});

test("without an approval, the version that the brief names stays behind, and not the newest", () => {
  const all = designs([page("table", 1), page("table", 2)]);
  expect(ofDiscussion(all, "Show the prices as in A1.")).toEqual([["A1", false]]);
  expect(ofDiscussion(all, "Show the prices on A1-sized paper.")).toEqual([["A2", false]]);
});

test("nobody misses what was set aside", () => {
  expect(ofDiscussion(designs([page("table", 1, { isSetAside: true })]))).toEqual([]);
  expect(ofDiscussion(designs([page("table", 1), page("table", 2, { isSetAside: true })]))).toEqual([["A1", false]]);
});

test("a brief of a plan counts only the mockups that are linked to it", () => {
  const all = designs([page("table", 1), page("table", 2), page("cards", 1)], ["cards1"]);
  expect(ofOutcome(all)).toEqual([]);
  expect(ofOutcome(all, "table")).toEqual([["A2", false]]);
  expect(ofOutcome(all, "cards", "table")).toEqual([["A2", false], ["B1", true]]);
  expect(ofOutcome(all, "gone")).toEqual([]);
});

test.each([
  [[], ["A1"], false, "A1 isn’t approved and won’t be sent"],
  [[], ["A1", "B1"], false, "A1 and B1 aren’t approved and won’t be sent"],
  [["A1"], ["B1", "C1"], false, "A1 will be included, but B1 and C1 won’t be sent"],
  [["A1"], [], true, "A1 will be included"],
  [["A1"], [], false, ""],
])("with %j approved and %j not, the notice says so", (included, missing, isApprovedHere, text) => {
  expect(mockupHeading({ included, missing, isApprovedHere })).toBe(text);
});

test("a brief needs a new approval once its text or a page of its mockups changed", () => {
  const studio = { path: "v1", digest: "one" };
  const ready: BriefRevision = { id: "ready", discussionId: "d", number: 1, title: "", markdown: "# Words", evidence: [], decisions: [], approvedAt: "", artifacts: [{ id: "table", label: "A1", kind: "design", revision: "table1", digest: "one", title: "table" }] };
  expect(isUnchanged(ready, "# Words", [page("table", 1, { studio })])).toBe(true);
  expect(isUnchanged(ready, "# Other words", [page("table", 1, { studio })])).toBe(false);
  // The Studio keeps the ID of a page that it changes.
  expect(isUnchanged(ready, "# Words", [page("table", 1, { studio: { ...studio, digest: "two" } })])).toBe(false);
  expect(isUnchanged(ready, "# Words", [page("table", 1, { studio, title: "Table of prices" })])).toBe(false);
});
