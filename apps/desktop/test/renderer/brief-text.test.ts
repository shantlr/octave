import { designReference, emptyBrief, renderBrief, type Brief, type Discussion } from "@octave/contracts";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { expect, test } from "vitest";
import { foldPlugin } from "../../src/renderer/fold-plugin.ts";
import { briefText } from "../../src/renderer/implementation/brief-text.ts";

const projects = [{ id: "a", name: "Shop" }, { id: "b", name: "Till" }].map((project) => ({ ...project, color: "#000000", agentOverride: null as never }));
const discussion: Discussion = { id: "talk", title: "Prices", isTitleProvisional: false, homeProjectId: "a", linkedProjectIds: [], closedAt: null } as unknown as Discussion;
const mockup = designReference({ id: "design-1", directionId: "direction-1" }, "A1");
const render = (brief: Partial<Brief>, linkedProjectIds: string[] = []) => renderBrief({ discussion: { ...discussion, linkedProjectIds }, projects, decisions: [], brief: { ...emptyBrief, goal: "Show a currency.", ...brief } });

test("what is on screen beside the brief is left out, and nothing else", () => {
  expect(briefText(render({ acceptanceChecks: "In euros", artifacts: [mockup] }), mockup)).toBe("Show a currency.\n\n## Acceptance checks\n\n- [ ] In euros");
  const other = { id: "sheet", kind: "sheet", label: "Rates", revision: null };
  expect(briefText(render({ artifacts: [other, mockup] }), mockup)).toBe("Show a currency.\n\n## Artifacts\n\n- Rates (sheet sheet)");
  // Without the record of its mockup, the line is all there is.
  expect(briefText(render({ artifacts: [mockup] }), undefined)).toContain("- A1 (design direction-1, revision design-1)");
  expect(briefText(render({}, ["b"]), undefined)).toBe("Show a currency.\n\nProject: Shop. Also concerns: Till");
  expect(briefText("Another form\n", undefined)).toBe("Another form");
});

const fold = (text: string) => renderToStaticMarkup(createElement(ReactMarkdown, { rehypePlugins: [foldPlugin], components: { div: ({ children }: { children?: ReactNode }) => createElement("details", null, children) } }, text)).replaceAll("\n", "");

test("everything after the opening paragraph folds", () => {
  expect(fold("One.\n\nTwo.\n\n- Three")).toBe("<p>One.</p><details><p>Two.</p><ul><li>Three</li></ul></details>");
  expect(fold("# Why\n\nOne.\n\nTwo.")).toBe("<h1>Why</h1><p>One.</p><details><p>Two.</p></details>");
  expect(fold("One.")).toBe("<p>One.</p>");
  expect(fold("")).toBe("");
  // A definition at the end still belongs to the link at the start.
  expect(fold("See [it].\n\nTwo.\n\n[it]: https://example.com")).toContain('<p>See <a href="https://example.com">it</a>.</p><details>');
});
