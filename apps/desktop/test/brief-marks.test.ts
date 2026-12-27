import { expect, test } from "vitest";
import { compareLines } from "../src/renderer/brief/marks.ts";

test("lines that were added and removed keep their place in the new text", () => {
  const before = "Goal\n\n## Open questions\n- Width?\n\n## Acceptance checks\n- Drag\n- Old";
  const { added, removed } = compareLines(before, "Goal, longer\n\n## Acceptance checks\n- Drag\n- Reset");
  expect([...added]).toEqual([1, 5]);
  expect([...removed]).toEqual([[1, ["Goal"]], [3, ["## Open questions", "- Width?"]], [5, ["- Old"]]]);
});

test("a new text is all added, and the same text has no marks", () => {
  expect([...compareLines("", "One\n\nTwo").added]).toEqual([1, 3]);
  const same = compareLines("One\nTwo", "One\nTwo");
  expect(same.added.size + same.removed.size).toBe(0);
});
