import { expect, test } from "vitest";
import { describePlace, InvalidCommandError, isInPlace, parseCommand, renderMessage, type PassageComment } from "../src/index.ts";

const comment: PassageComment = { id: "c", discussionId: "d", entryId: "e", start: 4, end: 7, quote: "two", place: 1, places: 1, text: "Why two?" };

test("a passage is found only exactly where it was", () => {
  const text = "one two one";
  expect(describePlace({ text, quote: "one", start: 8 })).toEqual({ place: 2, places: 2 });
  expect(isInPlace(text, comment)).toBe(true);
  // The same word is still there, but not in the same place.
  expect(isInPlace("one, two one", comment)).toBe(false);
  const second = { start: 8, end: 11, quote: "one", place: 2, places: 2 };
  expect(isInPlace(text, second)).toBe(true);
  // The words at the offsets still match. The changed number of places shows that they can be other ones.
  expect(isInPlace("one one one", second)).toBe(false);
  expect(describePlace({ text: "aaa", quote: "aa", start: 1 })).toEqual({ place: 2, places: 2 });
  expect(describePlace({ text: "aaa", quote: "", start: 0 })).toEqual({ place: 0, places: 0 });
});

test("a passage keeps its place when the growing reply repeats its words further down", () => {
  const first = { start: 0, end: 9, quote: "Section 3", place: 1, places: 1 };
  expect(isInPlace("Section 3, Section 30", first)).toBe(true);
  // A reply never gets shorter, so then it is another text.
  expect(isInPlace("Section 3", { ...first, places: 2 })).toBe(false);
});

test("without comments, a message is exactly what was typed", () => {
  expect(renderMessage("  Hello\n", [])).toBe("  Hello\n");
});

test("a message quotes every passage, and a general text comes last", () => {
  const code: PassageComment = { ...comment, quote: "if (a) {\n  b();", text: "Line one\nLine two", place: 2, places: 3 };
  expect(renderMessage(" \n", [comment])).toBe("> two\n\nWhy two?");
  expect(renderMessage("In general, yes.", [comment, code])).toBe(
    "> two\n\nWhy two?\n\n> if (a) {\n>   b();\n\n(Place 2 of 3 with these words in the reply)\n\nLine one\nLine two\n\n---\n\nIn general, yes.",
  );
});

test("answers to questions each carry the whole question", () => {
  const answer = (quote: string, text: string): PassageComment => ({ ...comment, entryId: null, isQuestion: true, start: 0, end: quote.length, quote, text });
  const answers = [answer("Should `repeat` be weekly?", "Yes.\nOn Mondays."), answer("Who picks the icon?", "The author.")];
  expect(renderMessage("Go on.", answers)).toBe("Question: Should `repeat` be weekly?\n\nYes.\nOn Mondays.\n\nQuestion: Who picks the icon?\n\nThe author.\n\n---\n\nGo on.");
  expect(parseCommand({ type: "comment.save", comment: answers[0] })).toEqual({ type: "comment.save", comment: answers[0] });
});

test("comment commands pass, and the note loses the space around it", () => {
  expect(parseCommand({ type: "comment.save", comment: { ...comment, text: " Why two?\n" } })).toEqual({ type: "comment.save", comment });
  const selection = { backendId: "b", modelId: null, thinkingId: null };
  const message = { type: "message.submit", discussionId: "d", submissionId: "s", text: "> two\n\nWhy?", selection, draft: { text: "", commentIds: ["c"] } };
  expect(parseCommand(message)).toEqual(message);
});

test.each([{ text: " " }, { quote: "tw" }, { quote: "   " }, { start: -1 }, { start: 4.5 }, { end: 4 }, { place: 0 }, { place: 2 }, { places: "1" }, { entryId: "" }, { path: "/" }, { isQuestion: true }, { entryId: null, isQuestion: false }])("an invalid comment is refused: %o", (change) => {
  expect(() => parseCommand({ type: "comment.save", comment: { ...comment, ...change } })).toThrow(InvalidCommandError);
});
