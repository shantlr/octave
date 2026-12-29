import type { DesignRevision } from "@octave/contracts";
import { expect, test } from "vitest";
import { withAsideRuns } from "../src/renderer/studio/aside-runs.ts";

/** Set-aside versions are in small letters. A group is in brackets. */
const strip = (names: string, selected: string) => {
  const versions = names.split(" ").map((id): DesignRevision => ({ id, directionId: "a", discussionId: "d", number: 1, parentId: null, title: id, source: { kind: "paste" }, createdAt: "", ...(id === id.toLowerCase() && { isSetAside: true }) }));
  return withAsideRuns(versions, selected).map((place) => (Array.isArray(place) ? `[${place.map(({ id }) => id).join(" ")}]` : place.id)).join(" ");
};

test.each([
  ["nothing set aside", "A B", "A", "A B"],
  ["a single one stays", "A b C", "A", "A b C"],
  ["two in a row", "A b c D", "A", "A [b c] D"],
  ["several runs keep their places", "a b C d E f g h", "C", "[a b] C d E [f g h]"],
  ["all but the selected one", "a b c", "b", "a b c"],
  ["each side of the selected one on its own", "a b c d e F", "c", "[a b] c [d e] F"],
  ["one is left on a side", "a b c d F", "b", "a b [c d] F"],
  ["the selected one at the edge", "a b c F", "a", "a [b c] F"],
  ["the selected one regroups after a switch", "a b c F", "F", "[a b c] F"],
])("%s", (_name, names, selected, expected) => {
  expect(strip(names, selected)).toBe(expected);
});
