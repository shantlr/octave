import { expect, test } from "vitest";
import { documentText, emptyBrief, readDocument } from "../src/index.ts";

const read = (text: string) => readDocument(emptyBrief, text)!;

test("a document of an agent is read with its headings in any case, its checkboxes and its wrapped lines", () => {
  const brief = read("Let people widen the list.\r\n\r\n## open Questions\n- Remember\n  the width?\n\n## Acceptance checks  \n- [ ] Drag the divider\n* [x] Keep the page visible\n");
  expect(brief).toMatchObject({ goal: "Let people widen the list.", openQuestions: "- Remember the width?" });
  expect(documentText(brief)).toBe("Let people widen the list.\n\n## Open questions\n- Remember the width?\n\n## Acceptance checks\n- Drag the divider\n- Keep the page visible");
});

test("no text is lost: other headings go to the goal, and reading what was written changes nothing", () => {
  const brief = read("## Goal\nWiden it.\n\n## Ruled out\n- A pop-up\n\n## Approach\nUse the divider.\n\n### Limits\n- 200 pixels\n\n## Parked for later\n- Memory");
  expect(brief).toMatchObject({ goal: "Widen it.\n\n## Approach\nUse the divider.\n\n### Limits\n- 200 pixels", ruledOut: "- A pop-up", parked: "- Memory" });
  const text = documentText(brief);
  expect(documentText(read(text))).toBe(text);
  const tricky = { ...emptyBrief, goal: "See:\n## Goal\n\\## parked for later" };
  expect(read(documentText(tricky)).goal).toBe(tricky.goal);
});

test("an empty goal leaves no gap at the beginning", () => {
  expect(documentText({ ...emptyBrief, openQuestions: "Which one?" })).toBe("## Open questions\n- Which one?");
  expect(documentText(emptyBrief)).toBe("");
});
