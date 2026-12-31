import type { DesignRevision, DesignsSnapshot, Entry, Run, RunStatus } from "@octave/contracts";
import { designRequest, directionLetter, fencedHtml, omittedHtml, withoutDesignRequest, withoutHtml, withSelectedDesign } from "@octave/contracts";
import { expect, test } from "vitest";
import { hasPage } from "../src/renderer/draft-message.ts";
import { askInDraft } from "../src/renderer/studio/ask.ts";
import { pastedHtml } from "../src/renderer/studio/fenced-html.ts";
import { mapOf } from "../src/renderer/studio/map/map-model.ts";
import { applyDesignsChange, designsOf, lookAt } from "../src/renderer/studio/studio-state.ts";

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
  expect(empty.text).toBe(`Mockup of \n\n${designRequest.file}`);
  const kept = askInDraft("A page with three prices\n", { type: "directions" });
  expect(kept.text.startsWith("A page with three prices\n\nCreate three")).toBe(true);
  expect(kept.text.slice(0, kept.cursor)).toBe("A page with three prices");
  expect(askInDraft(kept.text, { type: "directions" })).toEqual(kept);
});

test("another request takes the place of the first, and only the words stay", () => {
  const fresh = askInDraft("", { type: "directions" });
  expect(askInDraft(askInDraft("", { type: "mockup" }).text, { type: "directions" })).toEqual(fresh);
  // Words behind the request are words of the person as well.
  expect(askInDraft(`${askInDraft("A list", { type: "mockup" }).text}\n\nAnd one more thing`, { type: "directions" }).text).toBe(`A list\n\nAnd one more thing\n\n${designRequest.files}`);
});

const revision = (id: string, change: Partial<DesignRevision> = {}): DesignRevision => ({ id, directionId: "a", discussionId: "d", number: 1, parentId: null, title: id, source: { kind: "paste" }, createdAt: "", ...change });
const start: DesignsSnapshot = { directions: [], revisions: [], approvals: [], paneWidth: 620 };

/** The person put it there, so nothing about it is new. */
const added = ({ revision, direction }: { revision: DesignRevision; direction: DesignsSnapshot["directions"][number] | null }) => ({ type: "design.added" as const, revision, direction, reviewed: { revisionId: revision.id, directionId: revision.directionId, number: revision.number, digest: null, title: revision.title } });

test("designs are grouped by discussion and direction", () => {
  const direction = (id: string, position: number, discussionId = "d") => ({ id, discussionId, position });
  let designs = applyDesignsChange(start, added({ revision: revision("one"), direction: direction("a", 0) }));
  designs = applyDesignsChange(designs, added({ revision: revision("two", { number: 2, parentId: "one" }), direction: null }));
  designs = applyDesignsChange(designs, added({ revision: revision("copy", { directionId: "b", parentId: "two" }), direction: direction("b", 1) }));
  designs = applyDesignsChange(designs, added({ revision: revision("else", { directionId: "x", discussionId: "e" }), direction: direction("x", 0, "e") }));
  designs = applyDesignsChange(designs, { type: "design.approved", approval: { id: "p", discussionId: "d", revisionId: "one", afterRunId: null, createdAt: "" } });
  const own = designsOf(designs, "d");
  expect(own.directions.map(({ letter, revisions, origin }) => [letter, revisions.map(own.label), origin && own.label(origin)])).toEqual([
    ["A", ["A1", "A2"], undefined],
    ["B", ["B1"], "A2"],
  ]);
  expect([own.nextLabel(own.find("one")!), own.approvedId, designsOf(designs, "e").approvedId]).toEqual(["A3", "one", undefined]);
});

test("only an agent without a Studio folder is asked for HTML in its reply, and either request takes the place of the other", () => {
  const files = askInDraft("a list", { type: "directions" });
  const text = askInDraft("a list", { type: "directions" }, true);
  expect(files.text).toBe(`a list\n\n${designRequest.files}`);
  expect(text.text).toBe(`a list\n\n${designRequest.three}`);
  expect(askInDraft(text.text, { type: "directions" })).toEqual(files);
});

test("only the words of the person are left of a request, for whoever drafts a brief", () => {
  const read = (text: string) => withoutDesignRequest(withoutHtml(text));
  expect(read(askInDraft("A screen for runs.\n\nNo charts.", { type: "directions" }).text)).toBe("A screen for runs.\n\nNo charts.");
  expect(read(askInDraft("A screen for runs.", { type: "mockup" }).text)).toBe("A screen for runs.");
  const design = { label: "A1", title: "Runs", path: null };
  expect(read(withSelectedDesign(design, "darker", { html: "<p>1</p>" }))).toBe(`Selected in the Studio: mockup A1 “Runs”

This is its page:

${omittedHtml}

---

darker`);
  expect(read("Reply with one short sentence.")).toBe("Reply with one short sentence.");
});

test("a message is about the revision on screen, and on the map only about a screen that someone moved close to", () => {
  const direction = (id: string, position: number) => ({ id, discussionId: "d", position });
  const one = applyDesignsChange(start, added({ revision: revision("one"), direction: direction("a", 0) }));
  const two = applyDesignsChange(one, added({ revision: revision("two", { directionId: "b" }), direction: direction("b", 1) }));
  const selected = (snapshot: DesignsSnapshot, look: Parameters<typeof lookAt>[1]) => {
    const designs = designsOf(snapshot, "d");
    return lookAt(designs, look, mapOf(designs)).selected?.id;
  };
  expect(selected(start, {})).toBeUndefined();
  expect(selected(start, { screen: "revision" })).toBeUndefined();
  expect(selected(one, {})).toBe("one");
  // Two screens open on the map, and nobody chose one yet.
  expect(selected(two, {})).toBeUndefined();
  expect(selected(two, { focus: { screenId: "a" } })).toBe("one");
  expect(selected(two, { screen: "revision" })).toBe("two");
  expect(selected(two, { focus: { screenId: "gone" } })).toBeUndefined();
  expect(selected(two, { screen: "paste", revisionId: "one" })).toBeUndefined();
});

test("a page without a file goes once to each agent, and again after a run that failed or another agent", () => {
  const html = "<pre>```</pre>";
  const message = withSelectedDesign({ label: "A1", title: "Prices", path: null }, "darker", { html });
  const has = (runs: [backendId: string, status: RunStatus, text: string][], page = html) =>
    hasPage(
      {
        runs: runs.map(([backendId, status], index) => ({ id: `${index}`, discussionId: "d", status, agent: { backendId } }) as Run),
        entries: runs.map(([, , text], index) => ({ id: `e${index}`, discussionId: "d", runId: `${index}`, role: "user", text }) as Entry),
      },
      "d",
      "claude",
      page,
    );
  expect(has([])).toBe(false);
  expect(has([["claude", "completed", message]])).toBe(true);
  expect(has([["claude", "streaming", message]])).toBe(true);
  expect(has([["claude", "completed", message]], "<p>Other</p>")).toBe(false);
  expect(has([["claude", "failed", message]])).toBe(false);
  expect(has([["codex", "completed", message]])).toBe(false);
  expect(has([["claude", "completed", message], ["codex", "completed", "Hello"]])).toBe(false);
});
