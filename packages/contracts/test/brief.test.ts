import { expect, test } from "vitest";
import { briefFileName, emptyBrief, renderBrief, type DecisionRecord } from "../src/index.ts";

const projects = [
  { id: "p", name: "OES", color: "#000000", agentOverride: null },
  { id: "q", name: "Reginald", color: "#000000", agentOverride: null },
  { id: "x", name: "Unrelated", color: "#000000", agentOverride: null },
];
const discussion = { id: "d", title: "Passenger types", homeProjectId: "p", linkedProjectIds: ["q"], closedAt: null, agent: null };
const decision = (id: string, more: Partial<DecisionRecord> = {}): DecisionRecord => ({ id, discussionId: "d", sourceEntryId: "e", text: `Decision ${id}`, rationale: "", status: "active", ...more });

test("a brief contains what was chosen and nothing else", () => {
  const decisions = [
    decision("one", { text: "Missing means adult\nin every fixture", rationale: "Saved bookings stay valid" }),
    decision("two"),
    decision("excluded"),
    decision("withdrawn", { status: "withdrawn" }),
    decision("elsewhere", { discussionId: "other" }),
  ];
  const brief = { goal: "Ask for the passenger type.", openQuestions: "What about groups?\n\n- Do infants count?", acceptanceChecks: "1. Old bookings open", excludedDecisionIds: ["excluded"] };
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
