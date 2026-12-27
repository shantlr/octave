import { emptyBrief, maxMessageLength, type Brief, type BriefDraft } from "@octave/contracts";
import { expect, test } from "vitest";
import { documentText, readDocument } from "../src/renderer/handoff/document.ts";
import { applyBriefChange, briefWorkOf } from "../src/renderer/handoff/brief-state.ts";
import { addItems, openSections, replaceItems } from "../src/renderer/handoff/merge.ts";

const item = (text: string, id = "m") => ({ text, references: [{ kind: "message" as const, id }] });
const brief: Brief = { ...emptyBrief, goal: "Mine", openQuestions: "- Groups?\nInfants?\n" };

test("adding keeps every word, and repeats nothing", () => {
  const next = addItems(brief, "openQuestions", [item("Groups?"), item("Night trains?")])!;
  expect(next.openQuestions).toBe("- Groups?\nInfants?\nNight trains?");
  expect(next.evidence).toEqual([{ section: "openQuestions", ...item("Night trains?") }]);
  expect(addItems(brief, "goal", [item("Theirs")])!.goal).toBe("Mine\n\nTheirs");
  expect(addItems({ ...brief, goal: "x".repeat(maxMessageLength) }, "goal", [item("Theirs")])).toBeUndefined();
});

test("replacing takes only its own section, and the sources of lines that are gone", () => {
  const before = addItems(addItems(brief, "openQuestions", [item("Old?")])!, "goal", [item("Theirs")])!;
  const next = replaceItems(before, "openQuestions", [item("New?", "n")])!;
  expect(next).toMatchObject({ goal: "Mine\n\nTheirs", openQuestions: "New?" });
  expect(next.evidence.map(({ text }) => text)).toEqual(["Theirs", "New?"]);
});

test("a section is open while it has something new and no choice", () => {
  const proposal = { goal: [item("Mine")], openQuestions: [item("Groups?")], acceptanceChecks: [item("Check")], ruledOut: [item("Pop-up")], parked: [] };
  expect(openSections(brief, { proposal, choices: { ruledOut: "kept" } })).toEqual(["acceptanceChecks"]);
  expect(openSections(brief, { proposal: null, choices: {} })).toEqual([]);
});

test("suggestions stay while a later request runs or fails", () => {
  const draft = (id: string, more: Partial<BriefDraft>) => ({ id, discussionId: "d", proposal: null, ...more }) as BriefDraft;
  const proposal = { goal: [], openQuestions: [], acceptanceChecks: [], ruledOut: [], parked: [] };
  const work = [draft("one", { status: "completed", proposal }), draft("two", { status: "running" }), draft("two", { status: "failed" }), draft("three", { discussionId: "other" })].reduce((work, changed) => applyBriefChange(work, { type: "brief.draft-changed", draft: changed }), { drafts: [], revisions: [] } as Parameters<typeof applyBriefChange>[0]);
  expect(briefWorkOf(work, "d")).toMatchObject({ latest: { id: "two", status: "failed" }, suggested: { id: "one" } });
});

test("one document preserves heading-like goals, decisions and evidence for unchanged lines", () => {
  const before = addItems({ ...brief, goal: "Keep this example\n## Acceptance checks", excludedDecisionIds: ["d"] }, "acceptanceChecks", [item("First"), item("Second")])!;
  const text = documentText(before);
  const after = readDocument(before, text.replace("First", "Edited"))!;
  expect(after.goal).toBe(before.goal);
  expect(after.excludedDecisionIds).toEqual(["d"]);
  expect(after.evidence.map(({ text }) => text)).toEqual(["Second"]);
  expect(documentText(after)).toBe(text.replace("First", "Edited"));
  expect(readDocument(before, "x".repeat(maxMessageLength + 1))).toBeUndefined();
});
