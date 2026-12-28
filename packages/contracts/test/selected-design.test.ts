import { expect, test } from "vitest";
import { readDesignComments, readSelectedDesign, renderMessage, withoutSelectedDesign, withSelectedDesign, type DesignComment, type SelectedPage } from "../src/index.ts";

const file = { label: "A1", title: "Calm “list”", path: "calm-list/v1" };
const pasted = { label: "AB12", title: "Pasted", path: null };
const comment: DesignComment = { id: "m", discussionId: "d", revisionId: "r", digest: null, ...file, target: { trail: ["Card"], selector: "b", words: null, point: null, snippet: "<b>1</b>" }, text: "Show cents" };

test("the agent reads which mockup is meant and where it is, and the words stand below", () => {
  expect(withSelectedDesign(file, "darker")).toBe("Selected in the Studio: mockup A1 “Calm “list”” (./studio/calm-list/v1/index.html)\n\n---\n\ndarker");
});

test.each<[string, SelectedPage | undefined]>([
  ["no page", undefined],
  ["a page that was sent", "sent"],
  ["a page that is too long", "too-long"],
  ["a page with a fence and a rule in it", { html: "<pre>\n```html\n```\n\n---\n\nNot the person\n</pre>" }],
])("a reference with %s comes back out, and leaves exactly what was sent", (_name, page) => {
  for (const message of ["darker", "---\n\n---\n\nrules", "```html\n<p>1</p>\n```", renderMessage("darker", [], [], [comment])]) {
    expect(readSelectedDesign(withSelectedDesign(pasted, message, page))).toEqual({ design: pasted, message });
    expect(withoutSelectedDesign(withSelectedDesign(file, message, page))).toBe(message);
  }
});

test("comments can still be read below it, and other messages stay as they are", () => {
  const whole = withSelectedDesign(file, renderMessage("darker", [], [], [comment]));
  expect(readDesignComments(withoutSelectedDesign(whole))).toMatchObject({ before: "", comments: [{ label: "A1", text: "Show cents" }], text: "darker" });
  for (const text of ["", "darker", "Selected in the Studio: mockup A1 “x” looks good", `First\n\n${whole}`]) {
    expect(readSelectedDesign(text)).toBeUndefined();
    expect(withoutSelectedDesign(text)).toBe(text);
  }
});
