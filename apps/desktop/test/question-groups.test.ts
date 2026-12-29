import { emptyBrief, type Brief, type Implementation, type Outcome } from "@octave/contracts";
import { expect, test } from "vitest";
import { questionGroups } from "../src/renderer/conversation/question-groups.ts";

const outcome = (id: string, questions: string[], more: Partial<Outcome> = {}): Outcome => ({
  id, title: `Brief ${id}`, requires: [], mockups: [], ...more,
  document: `Goal of ${id}.${questions.length ? `\n\n## Open questions\n${questions.map(question => `- ${question}`).join("\n")}` : ""}\n\n## Parked for later\n- Later ${id}`,
});
const original: Brief = { ...emptyBrief, goal: "Both.", openQuestions: "- Old one?\n- Old two?", parked: "Old later" };
const groups = (brief: Brief | undefined, implementations: Implementation[] = []) => questionGroups({ discussionId: "d", brief, revisions: [], implementations });
const split = (...outcomes: Outcome[]): Brief => ({ ...original, plan: { branch: "main", outcomes } });

test("a discussion with a single brief has the questions of its text, each once", () => {
  expect(groups({ ...original, openQuestions: "- One?\n2. Two?\nOne?" })).toEqual([{ briefId: undefined, title: "", questions: ["One?", "Two?"], parked: ["Old later"], isLocked: false }]);
  expect(groups(undefined)).toMatchObject([{ questions: [], parked: [] }]);
});

test("after the split, only the questions of the new briefs count", () => {
  expect(groups(split(outcome("a", []), outcome("b", []))).flatMap(({ questions }) => questions)).toEqual([]);
  expect(groups(split(outcome("a", ["Width?"]), outcome("b", ["Width?", "Color?"])))).toMatchObject([
    { briefId: "a", title: "Brief a", questions: ["Width?"], parked: ["Later a"] },
    { briefId: "b", title: "Brief b", questions: ["Width?", "Color?"], parked: ["Later b"] },
  ]);
});

test("the briefs come in the order of the Briefs pane", () => {
  const order = groups(split(outcome("alone", ["1?"]), outcome("first", ["2?"]), outcome("second", ["3?"], { requires: ["first"] }))).map(({ briefId }) => briefId);
  expect(order).toEqual(["first", "second", "alone"]);
});

test("a brief whose implementation started is locked", () => {
  const brief = split(outcome("a", ["Width?"]), outcome("b", ["Color?"]));
  brief.plan!.history = { a: { version: 1, originalRevision: "ready" } };
  const revision = { id: "ready", discussionId: "d", number: 1, title: "", markdown: "", evidence: [], decisions: [], artifacts: [], approvedAt: "" };
  const work = { isDropped: false, status: "started", scope: { type: "brief", revisionId: "ready" } } as unknown as Implementation;
  expect(questionGroups({ discussionId: "d", brief, revisions: [revision], implementations: [work] }).map(({ isLocked }) => isLocked)).toEqual([true, false]);
});
