import { expect, test } from "vitest";
import { dragBy, insertRows, shiftOf, startDrag, stepRows } from "../src/renderer/row-drag.ts";

const ids = ["a", "b", "c", "d", "e"];
const heights = [10, 30, 10, 10, 10];
const held = (...names: string[]) => (id: string) => names.includes(id);
function dropped(grabbed: string, names: string[], dy: number) {
  const { others, held: block, to } = dragBy(startDrag(ids, heights, grabbed, held(...names)), dy);
  return insertRows(others, block, to).join("");
}

test("a single row moves once it passes the middle of its neighbor", () => {
  expect(dropped("c", ["c"], 4)).toBe("abcde");
  expect(dropped("c", ["c"], 6)).toBe("abdce");
  expect(dropped("c", ["c"], -14)).toBe("abcde");
  expect(dropped("c", ["c"], -16)).toBe("acbde");
  expect(dropped("c", ["c"], 500)).toBe("abdec");
  expect(dropped("c", ["c"], -500)).toBe("cabde");
});

test("separated rows gather around the grabbed one, in their order", () => {
  const drag = startDrag(ids, heights, "d", held("b", "d"));
  // Above d stand a and c, so the block starts at 20 and d stays at 50.
  expect(drag).toMatchObject({ home: 20, size: 40, to: 2 });
  expect([...drag.gather]).toEqual([["b", 10], ["d", 0]]);
  expect(["a", "c", "e"].map(id => shiftOf(drag, id))).toEqual([0, -30, 0]);
  expect(dropped("d", ["b", "d"], 0)).toBe("acbde");
  expect(dropped("d", ["b", "d"], -500)).toBe("bdace");
  expect(dropped("b", ["b", "d"], 500)).toBe("acebd");
});

test("a keyboard step moves the block one place and stops at the ends", () => {
  expect(stepRows(ids, "c", held("c"), 1).join("")).toBe("abdce");
  expect(stepRows(ids, "a", held("a"), -1)).toEqual(ids);
  expect(stepRows(ids, "c", held("b", "c"), -1).join("")).toBe("bcade");
  expect(stepRows(ids, "c", held("b", "c"), 1).join("")).toBe("adbce");
  expect(stepRows(ids, "d", held("b", "d"), -1).join("")).toBe("abdce");
  expect(stepRows(ids, "e", held("a", "e"), 1).join("")).toBe("bcdae");
  expect(stepRows(ids, "c", () => true, 1)).toEqual(ids);
});
