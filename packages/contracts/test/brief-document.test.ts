import { describe, expect, test } from "vitest";
import { documentText, emptyBrief, parkInDocument, readDocument } from "../src/index.ts";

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

describe("parking a question in the text of a brief", () => {
  const text = "Widen it.\n\n## Open questions\n- Remember\n  the width?\n- Who decides?\n\n## Acceptance checks\n- [ ] Drag it\n\n## Approach\nUse the divider.";

  test("moves the whole item, and leaves every other line as it was written", () => {
    const next = parkInDocument(text, "Remember the width?");
    expect(next).toBe("Widen it.\n\n## Open questions\n- Who decides?\n\n## Acceptance checks\n- [ ] Drag it\n\n## Approach\nUse the divider.\n\n## Parked for later\n- Remember the width?");
    expect(read(next)).toMatchObject({ openQuestions: "- Who decides?", parked: "- Remember the width?" });
  });

  test("joins what is parked already, and leaves no empty heading behind", () => {
    expect(parkInDocument("## Parked for later\n- Memory\n\n## Open questions\n* Who decides?\n\n## Ruled out\n- A pop-up", "Who decides?"))
      .toBe("## Parked for later\n- Memory\n- Who decides?\n\n## Ruled out\n- A pop-up");
    expect(parkInDocument("## Open questions\n- Who decides?", "Who decides?")).toBe("## Parked for later\n- Who decides?");
  });

  test("a question with the same words elsewhere in the brief stays there", () => {
    const next = parkInDocument("Who decides?\n\n## Open questions\n- Who decides?\n\n## Ruled out\n- Who decides?", "Who decides?");
    expect(read(next)).toMatchObject({ goal: "Who decides?", openQuestions: "", ruledOut: "- Who decides?", parked: "- Who decides?" });
  });
});
