import type { DecisionRecord, Entry } from "@octave/contracts";
import { expect, test } from "vitest";
import {
  decisionLimits,
  validateDecisionReport,
  type DecisionCheck,
  type DecisionProposal,
  type DecisionReport,
  type DecisionValidationSource,
  type KnownDecision,
  type ReviewComment,
  type UserMessageDelivery,
} from "../src/decision-evidence.ts";
import { buildDiscussionHandoff } from "../src/discussion-handoff.ts";

const discussionId = "octave-sidebar";
const runId = "run-1";

type Message = { entry: Entry; delivery: UserMessageDelivery };

function message(id: string, position: number, text: string, more: { status?: UserMessageDelivery["status"]; comments?: ReviewComment[]; run?: string; discussion?: string } = {}): Message {
  const { status = "read", comments = [], run = runId, discussion = discussionId } = more;
  return {
    entry: { id, discussionId: discussion, runId: run, role: "user", text },
    delivery: { entryId: id, discussionId: discussion, position, status, comments },
  };
}

function reply(id: string, text: string, discussion = discussionId): Entry {
  return { id, discussionId: discussion, runId, role: "agent", text };
}

function proposal(messageId: string, excerpt: string, text: string, more: Partial<DecisionProposal> = {}): DecisionProposal {
  return { text, rationale: "", messageId, commentId: null, excerpt, commitment: "explicit", replacesDecisionId: null, ...more };
}

function known(id: string, text: string, more: Partial<DecisionRecord> & Partial<Pick<KnownDecision, "evidence" | "undoneAt" | "replacedAt" | "editedAt">> = {}): KnownDecision {
  const { evidence = null, undoneAt = null, replacedAt = null, editedAt = null, ...record } = more;
  return { record: { id, discussionId, sourceEntryId: null, text, rationale: "", status: "active", ...record }, evidence, undoneAt, replacedAt, editedAt };
}

function source(messages: Message[], proposals: readonly unknown[], more: { readThrough?: number; decisions?: KnownDecision[]; replies?: Entry[]; report?: Partial<DecisionReport> } = {}): DecisionValidationSource {
  const { decisions = [], replies = [], report } = more;
  const readThrough = more.readThrough ?? Math.max(0, ...messages.filter(({ delivery }) => delivery.status === "read").map(({ delivery }) => delivery.position));
  return {
    report: { discussionId, runId, readThrough, proposals, ...report },
    entries: [...replies, ...messages.map(({ entry }) => entry)],
    deliveries: messages.map(({ delivery }) => delivery),
    decisions,
  };
}

const check = (...input: Parameters<typeof source>) => validateDecisionReport(source(...input));
const outcomes = (checks: DecisionCheck[]) => checks.map((result) => (result.status === "rejected" ? result.reason : result.status === "already-recorded" ? result.status : result.record.text));

function valid(result: DecisionCheck | undefined) {
  if (result?.status !== "structurally-valid") throw new Error(`Not valid: ${JSON.stringify(result)}`);
  return result;
}

/** What the integration would store for a valid result. */
function stored(id: string, result: DecisionCheck | undefined, more: Parameters<typeof known>[2] = {}): KnownDecision {
  const { record, evidence } = valid(result);
  return known(id, record.text, { ...record, evidence, ...more });
}

const plan = reply("plan", "I recommend SQLite for storage. For the shell I recommend Tauri. The sidebar could sort by activity.");
const review = message("review", 1, "(three comments on the plan)", {
  comments: [
    { id: "c1", quote: { entryId: "plan", text: "I recommend SQLite for storage." }, text: "yep, go with that" },
    { id: "c2", quote: { entryId: "plan", text: "For the shell I recommend Tauri." }, text: "No, Electron from day one" },
    { id: "c3", quote: { entryId: "plan", text: "The sidebar could sort by activity." }, text: "Looks interesting" },
    { id: "c4", quote: null, text: "Keep the project order stable" },
  ],
});

test("several review comments in one message each keep their own quoted passage", () => {
  const results = check(
    [review],
    [
      proposal("review", "yep, go with that", "Store data in SQLite", { commentId: "c1" }),
      proposal("review", "Electron from day one", "Use Electron", { commentId: "c2", rationale: "No later switch" }),
      proposal("review", "Looks interesting", "Sort the sidebar by activity", { commentId: "c3", commitment: "tentative" }),
      proposal("review", "Keep the project order stable", "Project order stays stable", { commentId: "c4" }),
    ],
    { replies: [plan] },
  );
  expect(outcomes(results)).toEqual(["Store data in SQLite", "Use Electron", "not-explicit", "Project order stays stable"]);
  expect(results[1]).toEqual({
    status: "structurally-valid",
    record: { discussionId, sourceEntryId: "review", text: "Use Electron", rationale: "No later switch", status: "active" },
    evidence: {
      discussionId,
      messageId: "review",
      messageRunId: runId,
      reportedByRunId: runId,
      commentId: "c2",
      quote: { entryId: "plan", text: "For the shell I recommend Tauri." },
      excerpt: "Electron from day one",
      start: 4,
      end: 25,
    },
    replacesDecisionId: null,
  });
  expect(valid(results[3]).evidence.quote).toBeNull();
});

test("a remark in a review has to be named, because the message text also holds the quotes", () => {
  const results = check([review], [proposal("review", "three comments", "Anything"), proposal("review", "yep, go with that", "Anything", { commentId: "c9" })], { replies: [plan] });
  expect(outcomes(results)).toEqual(["unknown-source", "unknown-source"]);
});

test("\"Looks interesting\" is kept out by the agent's reading, not by its words", () => {
  const praise = message("praise", 1, "Looks interesting");
  const approval = message("approval", 2, "Yes, use the Grid layout");
  const results = check([praise, approval], [proposal("praise", "Looks interesting", "Use the Grid layout", { commitment: "tentative" }), proposal("approval", "Yes, use the Grid layout", "Use the Grid layout")]);
  expect(outcomes(results)).toEqual(["not-explicit", "Use the Grid layout"]);
});

test("known limit: a wrong reading passes, so a valid result says nothing about what the user meant", () => {
  const [result] = check([message("praise", 1, "Looks interesting")], [proposal("praise", "Looks interesting", "Use the Grid layout")]);
  expect(result?.status).toBe("structurally-valid");
});

test("an agent's recommendation is never the evidence", () => {
  const pasted = message("pasted", 1, "> I recommend Tauri.\nWhat speaks for it?");
  const results = check(
    [pasted, review].map((item, index) => ({ ...item, delivery: { ...item.delivery, position: index + 1 } })),
    [
      proposal("plan", "I recommend SQLite", "Store data in SQLite"),
      proposal("review", "I recommend SQLite", "Store data in SQLite", { commentId: "c1" }),
      proposal("pasted", "I recommend Tauri.", "Use Tauri"),
      proposal("pasted", "Tauri.\nWhat speaks", "Use Tauri"),
    ],
    { replies: [plan] },
  );
  expect(outcomes(results)).toEqual(["not-user-message", "excerpt-not-found", "excerpt-not-found", "excerpt-not-found"]);
});

test("the excerpt has to be found, and in one place only", () => {
  const answers = message("answers", 1, "Storage: yes. Telemetry: yes, but off by default.");
  const results = check([answers], [proposal("answers", "yes", "Add telemetry"), proposal("answers", "absolutely", "Add telemetry"), proposal("answers", "Telemetry: yes, but off by default", "Telemetry is off by default")]);
  expect(outcomes(results)).toEqual(["excerpt-ambiguous", "excerpt-not-found", "Telemetry is off by default"]);
});

test.each([
  ["a line that continues the quote without a mark", "> For the shell\nI recommend Tauri.\n\nWhat speaks for it?"],
  ["a quote in a list", "- > I recommend Tauri.\n\nWhat speaks for it?"],
  ["a quote in a numbered list", "1. > I recommend Tauri.\n\nWhat speaks for it?"],
  ["a quote with Windows line breaks", "> For the shell\r\nI recommend Tauri.\r\n\r\nWhat speaks for it?"],
])("%s is not the user's own text", (_, text) => {
  const results = check([message("pasted", 1, text)], [proposal("pasted", "I recommend Tauri.", "Use Tauri"), proposal("pasted", "What speaks for it?", "Own words")]);
  expect(outcomes(results)).toEqual(["excerpt-not-found", "Own words"]);
});

test("the user's own text starts after an empty line, also when that line is marked", () => {
  const results = check([message("a", 1, "> Tauri?\n>\nNo, Electron"), message("b", 2, "> Tauri?\n\nNo, pnpm")], [proposal("a", "No, Electron", "Use Electron"), proposal("b", "No, pnpm", "Use pnpm")]);
  expect(outcomes(results)).toEqual(["Use Electron", "Use pnpm"]);
});

test("only whole words count, in any writing system", () => {
  const messages = [message("a", 1, "This is broken"), message("b", 2, "yes, as we said yesterday"), message("c", 3, "Don't use Tauri"), message("d", 4, "はい、SQLiteを使いましょう"), message("e", 5, "yes yes yes")];
  const results = check(messages, [proposal("a", "ok", "A"), proposal("b", "yes", "B"), proposal("c", "Don", "C"), proposal("d", "SQLiteを使いましょう", "D"), proposal("e", "yes yes", "E")]);
  expect(outcomes(results)).toEqual(["excerpt-not-found", "B", "excerpt-not-found", "D", "excerpt-ambiguous"]);
});

test("other line breaks still find the words, and the evidence keeps the original", () => {
  const text = "So:\r\nUse Grid (v2.0)\r\n  for every screen";
  const { excerpt, start, end } = valid(check([message("wrapped", 1, text)], [proposal("wrapped", "Use Grid (v2.0) for every screen", "Use Grid")])[0]).evidence;
  expect(excerpt).toBe("Use Grid (v2.0)\r\n  for every screen");
  expect(text.slice(start, end)).toBe(excerpt);
  expect(outcomes(check([message("dots", 1, "Use v2x0")], [proposal("dots", "Use v2.0", "Use v2")]))).toEqual(["excerpt-not-found"]);
});

const first = message("first", 1, "Use Grid for every screen");

test("a correction during steering outdates what was reported before it was read", () => {
  const early = proposal("first", "Use Grid for every screen", "Use Grid for every screen");
  const correction = message("correction", 2, "Only use Grid to compare variants");
  // Reported before the correction was read, checked while it is on its way, and once more after it was read.
  expect(outcomes(check([first, message("correction", 2, "Only use Grid to compare variants", { status: "pending" })], [early]))).toEqual(["stale"]);
  expect(outcomes(check([first, correction], [early], { readThrough: 1 }))).toEqual(["stale"]);
  // Both messages belong to one run. The new report cites the correction.
  const [result] = check([first, correction], [proposal("correction", "Only use Grid to compare variants", "Use Grid only to compare variants")]);
  expect(valid(result).evidence).toMatchObject({ messageId: "correction", messageRunId: runId });
});

test("an agent cannot have a decision from a message it had not read", () => {
  expect(outcomes(check([first], [proposal("first", "Use Grid", "Use Grid")], { readThrough: 0 }))).toEqual(["stale"]);
});

test("a correction names the decision it replaces, once, and never the other way round", () => {
  const recorded = known("d1", "Use Grid for every screen", { sourceEntryId: "first" });
  const correction = message("correction", 2, "Only use Grid to compare variants. Lists elsewhere.");
  const narrowed = proposal("correction", "Only use Grid to compare variants", "Use Grid only to compare variants", { replacesDecisionId: "d1" });
  const results = check([first, correction], [narrowed, proposal("correction", "Lists elsewhere", "Use lists elsewhere", { replacesDecisionId: "d1" })], { decisions: [recorded] });
  expect(results[0]).toMatchObject({ status: "structurally-valid", replacesDecisionId: "d1" });
  expect(results[1]).toMatchObject({ reason: "invalid-replacement" });

  const newer = known("d2", "Use Grid only to compare variants", { sourceEntryId: "correction" });
  const backwards = proposal("first", "Use Grid for every screen", "Grid everywhere", { replacesDecisionId: "d2" });
  expect(outcomes(check([first, correction], [backwards], { decisions: [newer] }))).toEqual(["invalid-replacement"]);
  const unknown = [narrowed, { ...narrowed, replacesDecisionId: "d9" }];
  expect(outcomes(check([first, correction], unknown, { decisions: [{ ...recorded, record: { ...recorded.record, status: "withdrawn" } }] }))).toEqual(["invalid-replacement", "invalid-replacement"]);
});

const onlyVariants = message("correction", 2, "Only use Grid to compare variants");
const narrowedGrid = proposal("correction", "Only use Grid to compare variants", "Use Grid only to compare variants", { replacesDecisionId: "d1" });

test("the user can go back to a replaced decision, but a delayed report cannot", () => {
  const decisions = [known("d1", "Use Grid for every screen", { sourceEntryId: "first", status: "withdrawn", replacedAt: 2 }), known("d2", "Use Grid only to compare variants", { sourceEntryId: "correction" })];
  const back = message("back", 3, "Go back: Grid for every screen");
  const again = proposal("first", "Use Grid for every screen", "Use Grid for every screen");
  const results = check([first, onlyVariants, back], [again, proposal("back", "Grid for every screen", "Use Grid for every screen", { replacesDecisionId: "d2" })], { decisions });
  expect(outcomes(results)).toEqual(["withdrawn", "Use Grid for every screen"]);
});

test("a replaced decision does not hold back other decisions of older messages, unlike an undone one", () => {
  const both = message("both", 1, "Use Grid. Use WAL.");
  const decisions = [stored("d1", check([both], [proposal("both", "Use Grid", "Use Grid")])[0], { status: "withdrawn", replacedAt: 2 })];
  expect(outcomes(check([both, onlyVariants], [proposal("both", "Use WAL", "Turn on WAL")], { decisions }))).toEqual(["Turn on WAL"]);
});

test("a decision from before deliveries were tracked can be corrected", () => {
  const untracked = { ...source([first, onlyVariants], [narrowedGrid], { decisions: [known("d1", "Use Grid for every screen", { sourceEntryId: "first" })] }), deliveries: [onlyVariants.delivery] };
  expect(validateDecisionReport(untracked)).toMatchObject([{ status: "structurally-valid", replacesDecisionId: "d1" }]);
  expect(validateDecisionReport({ ...untracked, entries: [onlyVariants.entry] })).toMatchObject([{ reason: "invalid-replacement" }]);
});

test("an edit by hand is only replaced by a message from after it", () => {
  const editedAt = (time: number) => [known("d1", "Grid, except in Settings", { sourceEntryId: "first", editedAt: time })];
  expect(check([first, onlyVariants], [narrowedGrid], { decisions: editedAt(3) })).toEqual([{ status: "rejected", reason: "manual-decision", conflictingDecisionId: "d1" }]);
  expect(outcomes(check([first, { ...onlyVariants, delivery: { ...onlyVariants.delivery, position: 4 } }], [narrowedGrid], { decisions: editedAt(3) }))).toEqual(["Use Grid only to compare variants"]);
});

test("a later report can add what a recorded decision replaces, without storing it twice", () => {
  const old = known("d1", "Use Grid for every screen", { sourceEntryId: "first" });
  const recorded = known("d2", "Use Grid only to compare variants", { sourceEntryId: "correction" });
  const late = (decisions: KnownDecision[], readThrough = 2) => check([first, onlyVariants], [narrowedGrid], { decisions, readThrough });
  expect(late([old, recorded])).toMatchObject([{ status: "already-recorded", decisionId: "d2", replacesDecisionId: "d1", evidence: { messageId: "correction" } }]);
  // Nothing is left to do once it was replaced, and none of the other rules is skipped.
  const undone = known("d3", "Something else", { status: "withdrawn", undoneAt: 3 });
  const notAllowed = [late([{ ...old, record: { ...old.record, status: "withdrawn" }, replacedAt: 2 }, recorded]), late([old, recorded], 1), late([old, recorded, undone]), late([{ ...old, editedAt: 3 }, recorded]), late([old, { ...recorded, editedAt: 3 }])];
  for (const results of notAllowed) expect(results).toEqual([{ status: "rejected", reason: "duplicate", conflictingDecisionId: "d2" }]);
});

test.each(["pending", "returned", "uncertain"] as const)("a message that is %s cannot support a decision", (status) => {
  const steering = message("steering", 2, "Use WAL", { status });
  const propose = [proposal("steering", "Use WAL", "Turn on WAL")];
  expect(outcomes(check([first, steering], propose))).toEqual(["delivery-unconfirmed"]);
  // The same without an entry, because it may be added only once the message was read.
  expect(outcomes(validateDecisionReport({ ...source([first, steering], propose), entries: [first.entry] }))).toEqual(["delivery-unconfirmed"]);
  // And without any delivery record, as for messages from before this was tracked.
  expect(outcomes(validateDecisionReport({ ...source([first, steering], propose), deliveries: [first.delivery] }))).toEqual(["delivery-unconfirmed"]);
});

test("an uncertain instruction holds back older messages, not newer ones, and a returned one holds back nothing", () => {
  const later = message("later", 3, "Turn on WAL");
  const propose = [proposal("first", "Use Grid", "Use Grid"), proposal("later", "Turn on WAL", "Turn on WAL")];
  const between = (status: UserMessageDelivery["status"]) => check([first, message("between", 2, "Forget Grid", { status }), later], propose);
  expect(outcomes(between("uncertain"))).toEqual(["stale", "Turn on WAL"]);
  expect(outcomes(between("returned"))).toEqual(["Use Grid", "Turn on WAL"]);
});

const header = message("header", 1, "Use a dark header. Keep the search field.");
const darkHeader = proposal("header", "Use a dark header", "The header is dark");

test("a delayed duplicate after Undo stays undone, also in other words and next to its siblings", () => {
  const siblings = [darkHeader, proposal("header", "Keep the search field", "The search field stays")];
  const recorded = check([header], siblings);
  expect(outcomes(recorded)).toEqual(["The header is dark", "The search field stays"]);

  const decisions = [stored("d1", recorded[0], { status: "withdrawn", undoneAt: 2 }), stored("d2", recorded[1])];
  const before = structuredClone(decisions);
  const again = check([header], [...siblings, proposal("header", "a dark header", "Header background: near black")], { decisions });
  expect(again).toEqual([
    { status: "rejected", reason: "withdrawn", conflictingDecisionId: "d1" },
    { status: "rejected", reason: "duplicate", conflictingDecisionId: "d2" },
    { status: "rejected", reason: "withdrawn", conflictingDecisionId: "d1" },
  ]);
  expect(decisions).toEqual(before);
});

test("no message from before an Undo can bring a decision back, but a later one can", () => {
  const decisions = [stored("d1", check([header], [darkHeader])[0], { status: "withdrawn", undoneAt: 3 })];
  const older = message("older", 2, "Yes, near black at the top is right");
  const newer = message("newer", 4, "On second thought, use a dark header");
  const results = check(
    [header, older, newer],
    [
      proposal("older", "near black at the top is right", "The top bar is near black"),
      proposal("older", "near black at the top is right", "The header is dark."),
      proposal("newer", "use a dark header", "The header is dark"),
    ],
    { decisions },
  );
  expect(outcomes(results)).toEqual(["before-undo", "withdrawn", "The header is dark"]);
});

test("a revoked decision without a known time or place blocks its whole message and the same text", () => {
  const decisions = [known("d1", "The header is dark", { sourceEntryId: "header", status: "withdrawn" })];
  const other = message("other", 2, "Use a dark header. Use WAL.");
  expect(outcomes(check([header, other], [proposal("other", "Use a dark header", "The header is dark !")], { decisions }))).toEqual(["withdrawn"]);
  const results = check([header, other], [proposal("header", "Keep the search field", "The search field stays"), proposal("other", "Use a dark header", "the header  is dark"), proposal("other", "Use WAL", "Turn on WAL")], { decisions });
  expect(outcomes(results)).toEqual(["withdrawn", "withdrawn", "Turn on WAL"]);
});

test("a decision that the user restored counts as active again", () => {
  const decisions = [stored("d1", check([header], [darkHeader])[0], { undoneAt: 2 })];
  expect(check([header], [darkHeader], { decisions })).toMatchObject([{ reason: "duplicate", conflictingDecisionId: "d1" }]);
  expect(outcomes(check([header], [proposal("header", "Keep the search field", "The search field stays")], { decisions }))).toEqual(["The search field stays"]);
});

test("one passage gives one decision within a report", () => {
  expect(outcomes(check([header], [darkHeader, darkHeader, proposal("header", "dark header. Keep", "Dark, with search")]))).toEqual(["The header is dark", "duplicate", "duplicate"]);
});

test("decisions written down by hand are neither repeated nor replaced", () => {
  const manual = known("manual", "Turn on WAL");
  const wal = message("wal", 2, "Turn on WAL. Actually, use rollback journals.");
  const results = check([first, wal], [proposal("wal", "Turn on WAL", "turn on WAL."), proposal("wal", "use rollback journals", "Use rollback journals", { replacesDecisionId: "manual" })], { decisions: [manual] });
  expect(results).toEqual([
    { status: "rejected", reason: "duplicate", conflictingDecisionId: "manual" },
    { status: "rejected", reason: "manual-decision", conflictingDecisionId: "manual" },
  ]);
  expect(manual).toEqual(known("manual", "Turn on WAL"));
});

test("another project's messages, quotes, decisions and undos have no part in the result", () => {
  const other = "oes-checkout";
  const secret = message("secret", 9, "Refund the customer", { discussion: other, status: "uncertain" });
  const quoting = message("quoting", 2, "(one comment)", { comments: [{ id: "c1", quote: { entryId: "secret-reply", text: "Refund rule" }, text: "Agreed" }] });
  const decisions = [
    known("theirs", "Use Grid", { discussionId: other }),
    known("undone", "Something else", { discussionId: other, status: "withdrawn", undoneAt: 99 }),
  ];
  const results = check(
    [first, quoting, secret, message("first", 5, "Secret with our ID", { discussion: other })],
    [
      proposal("secret", "Refund the customer", "Refund"),
      proposal("quoting", "Agreed", "Refund", { commentId: "c1" }),
      proposal("first", "Secret with our ID", "Secret"),
      proposal("first", "Use Grid", "Use Grid", { replacesDecisionId: "theirs" }),
      proposal("first", "Use Grid", "Use Grid"),
    ],
    { decisions, readThrough: 2, replies: [reply("secret-reply", "Refund rule", other)] },
  );
  expect(outcomes(results)).toEqual(["unknown-source", "quote-out-of-scope", "excerpt-not-found", "invalid-replacement", "Use Grid"]);
  expect(JSON.stringify(results)).not.toMatch(/refund|secret|oes/i);
});

test("a proposal with a wrong shape is refused without losing the others", () => {
  const good = proposal("first", "Use Grid", "Use Grid");
  const bad = [null, "Use Grid", [], {}, { ...good, discussionId: "oes-checkout" }, { ...good, excerpt: " " }, { ...good, commitment: "yes" }, { ...good, excerpt: "\0" }, { ...good, text: "x".repeat(decisionLimits.text + 1) }];
  expect(outcomes(check([first], [...bad, good]))).toEqual([...bad.map(() => "malformed"), "Use Grid"]);
});

test("positions without a clear order are a mistake of the caller", () => {
  expect(() => check([first, message("twin", 1, "Same place")], [])).toThrow(RangeError);
  expect(() => check([first], [], { readThrough: Number.NaN })).toThrow(RangeError);
});

test("a valid decision reaches the next session with its source", () => {
  const { record } = stored("d1", check([header], [darkHeader])[0]);
  expect(buildDiscussionHandoff({ discussionId, decisions: [record], entries: [header.entry] })).toMatchObject({
    status: "ready",
    decisions: [{ id: "d1", sourceEntryId: "header", text: "The header is dark", rationale: "" }],
  });
});
