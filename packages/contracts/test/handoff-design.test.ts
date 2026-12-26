import { expect, test } from "vitest";
import { briefDesign, designPolicy, designReference, emptyBrief, hasDesignPolicy, InvalidCommandError, omittedHtml, parseCommand, withDesign, withoutHtml } from "../src/index.ts";

const page = "<!doctype html>\n<html><body>Hi</body></html>";
const safe = (html = "", head = "") => `<!doctype html>\n<html${html}><head${head}><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${designPolicy}"></head><body></body></html>`;

test.each<[string, string, string]>([
  ["a block between words", `Before\n\`\`\`html\n${page}\n\`\`\`\nAfter`, `Before\n${omittedHtml}\nAfter`],
  ["several blocks", "```html\n<p>1</p>\n```\nand\n~~~HTML\n<p>2</p>\n~~~", `${omittedHtml}\nand\n${omittedHtml}`],
  ["a block that was cut off", "Here:\n```html\n<p>1</p>\n<p>2", `Here:\n${omittedHtml}`],
  ["a longer fence around a page with one", "````html\n<pre>\n```\n</pre>\n````\nEnd", `${omittedHtml}\nEnd`],
  ["a page without a block", `Look:\n${page}\nNicer?`, `Look:\n${omittedHtml}\nNicer?`],
  ["a page in a block of another name", `\`\`\`\n${page}\n\`\`\``, omittedHtml],
  ["an unfinished page without a block", "Look:\n<html lang='en'>\n<body>\nLast", `Look:\n${omittedHtml}\nLast`],
  ["an unfinished page in a block of another name, with words below", "```\n<!doctype html>\n<p>x\n```\nUse blue instead.", `${omittedHtml}\nUse blue instead.`],
  ["a page without its last tag, with words below", "<!doctype html>\n<p>One</p>\n\n<p>Two</p>\nUse blue instead.", `${omittedHtml}\nUse blue instead.`],
  ["words that begin with a tag", "look:\n<html> should have a lang attribute.\nAlso make it blue", "look:\n<html> should have a lang attribute.\nAlso make it blue"],
  ["words about a tag", "The <html> tag needs a lang.\n```ts\nconst a = 1;\n```", "The <html> tag needs a lang.\n```ts\nconst a = 1;\n```"],
])("an agent that drafts does not get %s", (_, text, expected) => {
  expect(withoutHtml(text)).toBe(expected);
});

test("only a page with the policy before everything else counts as safe", () => {
  expect(hasDesignPolicy(safe())).toBe(true);
  expect(hasDesignPolicy(safe(' lang="en" class="a > b"', ' id="x"'))).toBe(true);
  expect(hasDesignPolicy(page)).toBe(false);
  expect(hasDesignPolicy(`<!doctype html>\n<html><head><script>1</script></head><body>${safe()}</body></html>`)).toBe(false);
  expect(hasDesignPolicy(safe().replace("default-src 'none'", "default-src *"))).toBe(false);
});

test("a brief names one design, and other artifacts stay", () => {
  const other = { id: "log", kind: "recording", label: "Log", revision: null };
  const a1 = designReference({ id: "design-1", directionId: "direction-1" }, "A1");
  expect(a1).toEqual({ id: "direction-1", kind: "design", label: "A1", revision: "design-1" });
  const brief = { ...emptyBrief, artifacts: withDesign({ artifacts: [other] }, a1) };
  expect(briefDesign(brief)).toEqual(a1);
  expect(withDesign(brief, { ...a1, revision: "design-2" })).toEqual([other, { ...a1, revision: "design-2" }]);
  expect(withDesign(brief, null)).toEqual([other]);
});

test("the export takes identifiers and a page, and no path or text", () => {
  const command = { type: "brief.export-folder", revisionId: "brief-1", design: { revisionId: "design-1", html: page } };
  expect(parseCommand(command)).toEqual(command);
  expect(parseCommand({ ...command, design: null })).toEqual({ ...command, design: null });
  expect(parseCommand({ type: "brief.bundle", revisionId: "brief-1" })).toEqual({ type: "brief.bundle", revisionId: "brief-1" });
  for (const wrong of [{ ...command, path: "/tmp" }, { ...command, markdown: "Mine" }, { ...command, design: undefined }, { ...command, design: { revisionId: "design-1", html: " " } }, { ...command, design: { revisionId: "design-1", html: page, label: "A1" } }]) expect(() => parseCommand(wrong)).toThrow(InvalidCommandError);
});
