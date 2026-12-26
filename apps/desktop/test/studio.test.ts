import type { DesignRevision, DesignsSnapshot, Entry, Run } from "@octave/contracts";
import { designPageIntro, directionLetter, fencedHtml, omittedHtml, withoutDesignRequest, withoutHtml } from "@octave/contracts";
import { expect, test } from "vitest";
import { askInDraft } from "../src/renderer/studio/ask.ts";
import { pastedHtml } from "../src/renderer/studio/fenced-html.ts";
import { applyDesignsChange, designsOf, isKnownToAgent } from "../src/renderer/studio/studio-state.ts";

test.each<[string, string, string[]]>([
  ["a block", "Here:\n```html\n<p>1</p>\n```\nDone", ["<p>1</p>"]],
  ["a block without its end", "```html\n<p>1</p>\n", []],
  ["other languages", "```css\na{}\n```\n```\n<p>\n```", []],
  ["several, with words after the language", "```html one\n<p>1</p>\n```\n~~~HTML\n<p>2</p>\n~~~", ["<p>1</p>", "<p>2</p>"]],
  ["a fence inside a longer one", "````html\n<pre>\n```\n</pre>\n````", ["<pre>\n```\n</pre>"]],
  ["HTML that is quoted in another block", "````md\n```html\n<p>\n```\n````", []],
  ["a block in a list", "1. First\n\n   ```html\n   <p>\n     x\n   </p>\n   ```", ["<p>\n  x\n</p>"]],
  ["Windows line ends", "```html\r\n<p>1</p>\r\n```\r\n", ["<p>1</p>"]],
  ["a page with an indented fence in it", "```html\n<pre>\n    ```\n</pre>\n```", ["<pre>\n    ```\n</pre>"]],
  ["an empty block", "```html\n\n```", []],
  ["code inside a sentence", "Use ```html``` here\n<p>", []],
])("finds %s", (_name, text, blocks) => {
  expect(fencedHtml(text)).toEqual(blocks);
});

test("a pasted reply gives its page, and plain words give nothing", () => {
  expect(pastedHtml("Sure!\n```html\n<p>1</p>\n```")).toBe("<p>1</p>");
  expect(pastedHtml("<p>1</p>")).toBe("<p>1</p>");
  const guide = "<!doctype html>\n<pre>\n```html\n<b>x</b>\n```\n</pre>";
  expect(pastedHtml(guide)).toBe(guide);
  expect(pastedHtml("1 < 2, just words")).toBeUndefined();
});

test("directions are named like columns of a sheet", () => {
  expect([0, 25, 26, 27, 52].map(directionLetter)).toEqual(["A", "Z", "AA", "AB", "BA"]);
});

test("a request never replaces what is written, and asking twice adds nothing", () => {
  const empty = askInDraft("", { type: "mockup" });
  expect(empty.text.slice(0, empty.cursor)).toBe("Mockup of ");
  expect(empty.text).toContain("```html block");
  const kept = askInDraft("A page with three prices\n", { type: "directions" });
  expect(kept.text.startsWith("A page with three prices\n\nShow three")).toBe(true);
  expect(kept.text.slice(0, kept.cursor)).toBe("A page with three prices");
  expect(askInDraft(kept.text, { type: "directions" })).toEqual(kept);
  const change = askInDraft("larger title", { type: "changes", title: "Prices", label: "A2", html: "<pre>```</pre>" });
  expect(change.text.startsWith("Change the mockup “Prices” (A2): larger title\n\n")).toBe(true);
  // The memory looks for these words, so that nothing in the page counts as said by the person.
  expect(change.text).toContain(`${designPageIntro}\`\`\`\`html\n<pre>`);
  // The page itself has a fence, so the one around it is longer.
  expect(fencedHtml(change.text)).toEqual(["<pre>```</pre>"]);
});

test("another request takes the place of the first, and only the words stay", () => {
  const change = (title: string, label: string, html?: string) => ({ type: "changes" as const, title, label, ...(html !== undefined && { html }) });
  const fresh = askInDraft("", { type: "directions" });
  expect(askInDraft(askInDraft("", { type: "mockup" }).text, { type: "directions" })).toEqual(fresh);

  // The second one goes without markup, and its rules are part of the first.
  const pasted = askInDraft("larger title", change("Pasted", "A2", "<pre>```</pre>\n<p>old</p>"));
  const next = askInDraft(pasted.text, change("Prices (new)", "A1"));
  expect(next.text.startsWith("Change the mockup “Prices (new)” (A1): larger title\n\n")).toBe(true);
  for (const absent of ["Pasted", "old", "This is the mockup"]) expect(next.text).not.toContain(absent);
  expect(askInDraft(next.text, change("Pasted", "A2", "<pre>```</pre>\n<p>old</p>"))).toEqual(pasted);

  // Words behind the request are words of the person as well.
  expect(askInDraft(`${pasted.text}\n\nAnd one more thing`, change("Prices", "A1")).text).toContain("larger title\n\nAnd one more thing\n\nReply with one");
});

const revision = (id: string, change: Partial<DesignRevision> = {}): DesignRevision => ({ id, directionId: "a", discussionId: "d", number: 1, parentId: null, title: id, source: { kind: "paste" }, createdAt: "", ...change });
const start: DesignsSnapshot = { directions: [], revisions: [], approvals: [], paneWidth: 620 };
const reply = (id: string, text = "```html\n<p>\n```"): Entry => ({ id, discussionId: "d", runId: id, role: "agent", text });

test("designs are grouped by discussion and direction", () => {
  const direction = (id: string, position: number, discussionId = "d") => ({ id, discussionId, position });
  let designs = applyDesignsChange(start, { type: "design.added", revision: revision("one"), direction: direction("a", 0) });
  designs = applyDesignsChange(designs, { type: "design.added", revision: revision("two", { number: 2, parentId: "one" }), direction: null });
  designs = applyDesignsChange(designs, { type: "design.added", revision: revision("copy", { directionId: "b", parentId: "two" }), direction: direction("b", 1) });
  designs = applyDesignsChange(designs, { type: "design.added", revision: revision("else", { directionId: "x", discussionId: "e" }), direction: direction("x", 0, "e") });
  designs = applyDesignsChange(designs, { type: "design.approved", approval: { id: "p", discussionId: "d", revisionId: "one", afterRunId: null, createdAt: "" } });
  const own = designsOf(designs, "d");
  expect(own.directions.map(({ letter, revisions, origin }) => [letter, revisions.map(own.label), origin && own.label(origin)])).toEqual([
    ["A", ["A1", "A2"], undefined],
    ["B", ["B1"], "A2"],
  ]);
  expect([own.nextLabel(own.find("one")!), own.approvedId, designsOf(designs, "e").approvedId]).toEqual(["A3", "one", undefined]);
});

test("the agent gets the markup unless the design is the last one it wrote", () => {
  const written = revision("written", { source: { kind: "reply", entryId: "r1", block: 0 } });
  const copy = revision("copy", { directionId: "b", parentId: "written", source: { kind: "branch" } });
  const pasted = revision("pasted", { number: 2 });
  const designs = designsOf({ ...start, directions: [{ id: "a", discussionId: "d", position: 0 }, { id: "b", discussionId: "d", position: 1 }], revisions: [written, pasted, copy] }, "d");
  const run = (id: string, backendId = "claude-code") => ({ id, discussionId: "d", agent: { backendId, modelId: null, thinkingId: null } }) as Run;
  const isKnown = (one: DesignRevision, entries: Entry[], runs = entries.map(({ id }) => run(id)), receiver = "claude-code") => isKnownToAgent(one, designs, { entries, runs }, receiver);
  expect([isKnown(written, [reply("r1"), reply("r2", "Fine")]), isKnown(copy, [reply("r1")])]).toEqual([true, true]);
  expect([isKnown(pasted, [reply("r1")]), isKnown(written, [reply("r1"), reply("r2")]), isKnown(written, [reply("r1", "```html\n<p>\n```\n```html\n<b>\n```")])]).toEqual([false, false, false]);
  // Another agent, now or in between, starts with a shortened history.
  expect(isKnown(written, [reply("r1")], undefined, "codex")).toBe(false);
  expect(isKnown(written, [reply("r1")], [run("r1"), run("r2", "codex")])).toBe(false);
});

test("only the words of the person are left of a request, for whoever drafts a brief", () => {
  const read = (text: string) => withoutDesignRequest(withoutHtml(text));
  expect(read(askInDraft("A screen for runs.\n\nNo charts.", { type: "directions" }).text)).toBe("A screen for runs.\n\nNo charts.");
  expect(read(askInDraft("A screen for runs.", { type: "mockup" }).text)).toBe("A screen for runs.");
  const { text, cursor } = askInDraft("", { type: "changes", title: "Runs", label: "A1", html: "<p>1</p>" });
  expect(read(`${text.slice(0, cursor)}darker${text.slice(cursor)}`)).toBe(`Change the mockup “Runs” (A1): darker\n\nThis is the mockup I mean:\n\n${omittedHtml}`);
  expect(read("Reply with one short sentence.")).toBe("Reply with one short sentence.");
});
