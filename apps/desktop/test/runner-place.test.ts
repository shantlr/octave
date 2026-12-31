import { expect, test } from "vitest";
import { describeRunner } from "../src/renderer/runner-place.ts";
import { discussion } from "./sample-workspace.ts";

const runners = [
  { id: "r1", name: "build-vps", host: "build", enabled: true },
  { id: "r2", name: "data-box", host: "data", enabled: false },
];
const local = discussion("plan");
const on = (id: string, runnerId?: string) => discussion(id, { ...(runnerId && { runnerId }) });

test("a session names its own runner, also a disabled one", () => {
  expect(describeRunner(on("a", "r1"), [], runners)).toBe("Runs on build-vps");
  expect(describeRunner(on("a", "r2"), [], runners)).toBe("Runs on data-box");
  expect(describeRunner(on("a", "r1"), [on("b", "r2")], runners)).toBe("Runs on build-vps");
});

test("a session on this Mac names nothing", () => {
  expect(describeRunner(local, [], runners)).toBeUndefined();
  expect(describeRunner(local, [on("a"), on("b")], runners)).toBeUndefined();
});

test.each([
  ["one of two", [on("a", "r2"), on("b")], "1 of 2 implementations on data-box"],
  ["the only one", [on("a", "r2")], "1 of 1 implementation on data-box"],
  ["several on one runner", [on("a", "r1"), on("b", "r1"), on("c")], "2 of 3 implementations on build-vps"],
  ["several runners", [on("a", "r1"), on("b", "r2"), on("c"), on("d", "r1")], "2 of 4 implementations on build-vps, 1 on data-box"],
])("a folded discussion counts %s", (_name, below, text) => {
  expect(describeRunner(local, below, runners)).toBe(text);
});

test("a runner that is not known is still a runner", () => {
  expect(describeRunner(on("a", "gone"), [])).toBe("Runs on an unknown runner");
});
