import { expect, test } from "vitest";
import { InvalidCommandError, parseCommand, parseTarget, readCodeComments, readDesignComments, renderMessage, type CodeComment, type DesignComment, type PassageComment } from "../src/index.ts";

const target = { trail: ["Cards", "Balance card", "$48,250"], selector: "#a > b:nth-of-type(2)", words: null, point: null, snippet: "<b>$48,250</b>" };
const comment: DesignComment = { id: "m", discussionId: "d", revisionId: "r", digest: null, label: "A1", title: "Cash “flow”", path: "cash/v1", target, text: "Show cents" };
const passage: PassageComment = { id: "p", discussionId: "d", entryId: "e", start: 0, end: 3, quote: "two", place: 1, places: 1, text: "Why?" };
const code: CodeComment = { id: "c", discussionId: "d", repositoryId: "r", repositoryName: "web", path: "a.ts", side: "current", start: 1, end: 1, excerpt: "a()", revision: { head: "abc", version: "def" }, text: "Rename", isAdded: true };
const { label: _label, title: _title, path: _path, ...added } = comment;

test("a message names the file, the element and how to find it, between replies and code", () => {
  expect(renderMessage("Typed", [passage], [code], [comment])).toMatch(/^> two\n\nWhy\?\n\nMockup A1 “Cash “flow”” \(\.\/studio\/cash\/v1\/index\.html\), element “Cards › Balance card › \$48,250”\nSelector: ` #a > b:nth-of-type\(2\) `\n\n```html\n<b>\$48,250<\/b>\n```\n\nShow cents\n\n`a\.ts`, line 1[^]*---\n\nTyped$/);
  expect(renderMessage("", [], [], [{ ...comment, path: null, target: { ...target, point: { x: 10, y: 90 } } }])).toContain("Mockup A1 “Cash “flow””, element “Cards › Balance card › $48,250”, at 10% from the left and 90% from the top\n");
});

test("a sent message shows the same comments again, whatever the page has in it", () => {
  const second = { ...comment, label: "AB12", path: null, target: { ...target, selector: "#a\\`b", words: { text: "Save", index: 0 }, snippet: "<pre>\n```html\n</pre>" }, text: "Two\n\nparts" };
  const text = renderMessage("Typed\n\n---\n\nmore", [passage], [], [comment, second]);
  expect(readDesignComments(text)).toEqual({
    before: "> two\n\nWhy?",
    comments: [
      { label: "A1", title: "Cash “flow”", path: "cash/v1", trail: "Cards › Balance card › $48,250", selector: target.selector, snippet: target.snippet, text: "Show cents" },
      { label: "AB12", title: "Cash “flow”", path: null, trail: "Cards › Balance card › $48,250", selector: "#a\\`b", snippet: second.target.snippet, text: "Two\n\nparts" },
    ],
    text: "Typed\n\n---\n\nmore",
  });
  const mixed = readCodeComments(renderMessage("", [], [code], [comment]))!;
  expect(mixed.comments).toHaveLength(1);
  expect(readDesignComments(mixed.before)?.comments).toHaveLength(1);
  expect(readDesignComments("Mockup A1 “x” looks good")).toBeUndefined();
});

test("a comment passes with its target, and nobody can say what the revision is called", () => {
  expect(parseCommand({ type: "design-comment.save", comment: { ...added, text: " Show cents\n" } })).toEqual({ type: "design-comment.save", comment: added });
  expect(() => parseCommand({ type: "design-comment.save", comment })).toThrow(InvalidCommandError);
});

test.each([
  { trail: [] }, { trail: [" "] }, { trail: Array(13).fill("a") }, { trail: ["a".repeat(81)] }, { selector: "" }, { selector: "a\nb" }, { snippet: "x".repeat(1201) }, { snippet: "a\0b" },
  { words: { text: "a", index: -1 } }, { words: "a" }, { words: undefined }, { point: { x: 101, y: 0 } }, { point: { x: 1.5, y: 0 } }, { extra: 1 },
])("what a page claims about a target is refused: %o", (change) => {
  expect(parseTarget({ ...target, ...change })).toBeUndefined();
  expect(() => parseCommand({ type: "design-comment.save", comment: { ...added, target: { ...target, ...change } } })).toThrow(InvalidCommandError);
});

test("each group travels as one comment, with the parts and freehand geometry kept in order", () => {
  const other = { ...target, trail: ["Income"], selector: "#income", snippet: "<b>Income</b>" };
  const drawing = { width: 640, height: 480, points: [[10, 70], [20, 50], [30, 70]] };
  const save = (target: unknown) => parseCommand({ type: "design-comment.save", comment: { ...added, target } });
  expect(() => save({ drawings: [{ ...drawing, circled: Array(5).fill(target) }] })).toThrow(InvalidCommandError);
  expect(() => save({ drawings: [{ ...drawing, circled: [drawing] }] })).toThrow(InvalidCommandError);
  const elements = { elements: [target, other] };
  const drawings = { drawings: [drawing] };
  const message = (target: unknown) => {
    const command = save(target);
    if (command.type !== "design-comment.save") throw new Error("Expected a design comment");
    return { ...comment, target: command.comment.target };
  };
  const sent = readDesignComments(renderMessage("", [], [], [message(elements), message(drawings)]));
  expect(sent?.comments).toMatchObject([
    { selector: target.selector + ", #income", snippet: expect.stringContaining(other.snippet), text: comment.text },
    { trail: "Drawing [10,50 to 30,70 px]", snippet: expect.stringContaining('points="10,70 20,50 30,70"'), text: comment.text },
  ]);
  for (const invalid of [{ ...elements, ...drawings }, { elements: [target, drawing] }, { drawings: [target] }, { drawings: [] }, { drawings: [{ ...drawing, points: [[1, 2], [Infinity, 4]] }] }]) {
    expect(() => save(invalid)).toThrow(InvalidCommandError);
  }
});
