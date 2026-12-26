import { expect, test } from "vitest";
import { briefFileName, currentEvidence, emptyBrief, parseCommand, renderBrief, type Brief, type DecisionRecord } from "../src/index.ts";

const projects = [
  { id: "p", name: "OES", color: "#000000", agentOverride: null },
  { id: "q", name: "Reginald", color: "#000000", agentOverride: null },
  { id: "x", name: "Unrelated", color: "#000000", agentOverride: null },
];
const discussion = { id: "d", title: "Passenger types", isTitleProvisional: false, homeProjectId: "p", linkedProjectIds: ["q"], closedAt: null, agent: null };
const decision = (id: string, more: Partial<DecisionRecord> = {}): DecisionRecord => ({ id, discussionId: "d", sourceEntryId: "e", text: `Decision ${id}`, rationale: "", status: "active", ...more });

test("a brief contains what was chosen and nothing else", () => {
  const decisions = [
    decision("one", { text: "Missing means adult\nin every fixture", rationale: "Saved bookings stay valid" }),
    decision("two"),
    decision("excluded"),
    decision("withdrawn", { status: "withdrawn" }),
    decision("elsewhere", { discussionId: "other" }),
  ];
  const brief = { ...emptyBrief, goal: "Ask for the passenger type.", openQuestions: "What about groups?\n\n- Do infants count?", acceptanceChecks: "1. Old bookings open", excludedDecisionIds: ["excluded"] };
  expect(renderBrief({ discussion, projects, decisions, brief })).toBe(`# Passenger types

Project: OES. Also concerns: Reginald

## Goal

Ask for the passenger type.

## Decisions

- Missing means adult
  in every fixture
  - Why: Saved bookings stay valid
- Decision two

## Open questions

- What about groups?
- Do infants count?

## Acceptance checks

- [ ] Old bookings open
`);
});

test("empty parts leave no empty headings", () => {
  expect(renderBrief({ discussion: { ...discussion, linkedProjectIds: [] }, projects, decisions: [], brief: emptyBrief })).toBe("# Passenger types\n\nProject: OES\n");
});

test("file names are safe for any title", () => {
  expect(briefFileName("Où va ../../l'été?")).toBe("ou-va-l-ete-brief.md");
  expect(briefFileName("🎉")).toBe("discussion-brief.md");
});

test("what was dropped, put off and attached comes after the rest", () => {
  const brief: Brief = { ...emptyBrief, goal: "Goal", ruledOut: "Ask on every page", parked: "- Night trains", artifacts: [{ id: "design-1", kind: "design", label: "Checkout form", revision: "3" }] };
  expect(renderBrief({ discussion, projects, decisions: [], brief })).toContain("## Ruled out\n\n- Ask on every page\n\n## Parked for later\n\n- Night trains\n\n## Artifacts\n\n- Checkout form (design design-1, revision 3)\n");
});

test("evidence counts only while its line is there, word for word", () => {
  const references = [{ kind: "message" as const, id: "m" }];
  const evidence = [
    { section: "goal" as const, text: "Ask for the type.", references },
    { section: "parked" as const, text: "Night trains", references },
    { section: "parked" as const, text: "Groups", references },
    { section: "ruledOut" as const, text: "Night trains", references },
  ];
  expect(currentEvidence({ ...emptyBrief, goal: "First. Ask for the type.", parked: "* Night trains\nGroups of ten", evidence }).map(({ section, text }) => [section, text])).toEqual([["goal", "Ask for the type."], ["parked", "Night trains"]]);
});

test.each([
  ["a field that nobody knows", { ...emptyBrief, secret: "x" }],
  ["a missing field", { goal: "Goal" }],
  ["evidence for a section that does not exist", { ...emptyBrief, evidence: [{ section: "decisions", text: "a", references: [] }] }],
  ["a source of an unknown kind", { ...emptyBrief, evidence: [{ section: "goal", text: "a", references: [{ kind: "file", id: "a" }] }] }],
  ["an artifact without a name", { ...emptyBrief, artifacts: [{ id: "a", kind: "design", label: " ", revision: null }] }],
])("a brief with %s is refused", (_, brief) => {
  expect(() => parseCommand({ type: "brief.save", discussionId: "d", brief })).toThrow();
});

test("a brief command arrives as it was sent", () => {
  const command = { type: "brief.approve", discussionId: "d", revisionId: "r", brief: { ...emptyBrief, goal: "Goal" }, markdown: "# Title\n" };
  expect(parseCommand(command)).toEqual(command);
  expect(() => parseCommand({ type: "brief.choose", draftId: "a", section: "goal", choice: "maybe", brief: emptyBrief })).toThrow();
});
