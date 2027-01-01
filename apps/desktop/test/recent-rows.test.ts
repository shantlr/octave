import { expect, test } from "vitest";
import { needsYou, recentRows } from "../src/renderer/recent-rows.ts";
import { discussion } from "./sample-workspace.ts";

const open = ["a", "b", "c", "d", "e"].map((id) => discussion(id));
const ids = (statuses: Record<string, string>, waited: string[] = [], recentIds = ["c", "a"]) => {
  const { recent, waiting } = recentRows(open, recentIds, Object.keys(statuses).filter((id) => needsYou(statuses[id])), waited);
  return { recent: recent.map(({ id }) => id), waiting: waiting.map(({ id }) => id) };
};

test("only sessions outside the recent ones count as waiting, and only while they need the person", () => {
  expect(ids({ a: "Question", b: "New", c: "New", d: "Working", e: "Failed" })).toEqual({ recent: ["c", "a"], waiting: ["b", "e"] });
  expect(ids({ b: "", d: "Offline", e: "Interrupted" })).toEqual({ recent: ["c", "a"], waiting: [] });
});

test("one that starts to wait goes below those that waited already", () => {
  expect(ids({ b: "New", d: "Question", e: "New" }, ["e", "d"]).waiting).toEqual(["e", "d", "b"]);
});

test("a session that is not open has no row", () => {
  expect(ids({}, [], ["gone", "b"]).recent).toEqual(["b"]);
});
