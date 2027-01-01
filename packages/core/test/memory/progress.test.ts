import { expect, test } from "vitest";
import { briefsOf, progressOf, workStateOf, type Approval, type WorkState } from "../../src/memory/lifecycle/progress.ts";

let number = 0;
const approval = (title: string, works: WorkState[] = [], outcomeId: string | null = null): Approval => ({ id: `r${++number}`, number, title, approvedAt: "2026-01-01T00:00:00Z", outcomeId, works });
const plan = (...outcomeIds: string[]) => ({ outcomeIds: new Set(outcomeIds), originals: new Map<string, string>() });

test("a discussion is over once each of its briefs is", () => {
  expect(progressOf([], undefined)).toBeUndefined();
  expect(progressOf([approval("Racks")], undefined)).toBe("open");
  expect(progressOf([approval("Racks", ["merged"])], undefined)).toBe("merged");
  expect(progressOf([approval("Racks", ["dropped"])], undefined)).toBe("dropped");
  // One went into the code, and what was given up beside it changes nothing about that.
  expect(progressOf([approval("Racks", ["merged"], "a"), approval("Trays", ["dropped"], "b")], plan("a", "b"))).toBe("merged");
  expect(progressOf([approval("Racks", ["merged"], "a"), approval("Trays", ["open"], "b")], plan("a", "b"))).toBe("open");
  expect(progressOf([approval("Racks", ["merged"], "a"), approval("Trays", [], "b")], plan("a", "b"))).toBe("open");
  // The person took the other one out of the plan, so it can never start.
  expect(progressOf([approval("Racks", ["merged"], "a"), approval("Trays", [], "b")], plan("a"))).toBe("merged");
  // Approved again after its merge, and more is to come.
  expect(progressOf([approval("Racks", ["merged"]), approval("Racks")], undefined)).toBe("open");
  // In two repositories, both have to end.
  expect(progressOf([approval("Racks", ["merged", "open"])], undefined)).toBe("open");
});

test("approvals of one brief belong together, and another brief stands apart", () => {
  const titles = (approvals: Approval[]) => briefsOf(approvals).map((brief) => brief.map(({ title }) => title));
  expect(titles([approval("Racks", [], "a"), approval("Trays", [], "b"), approval("Better racks", [], "a")])).toEqual([["Racks", "Better racks"], ["Trays"]]);
  expect(titles([approval("Racks"), approval("Better racks")])).toEqual([["Racks", "Better racks"]]);
  expect(titles([approval("Racks", ["open"]), approval("Trays")])).toEqual([["Racks"], ["Trays"]]);
  expect(titles([approval("Racks", ["open"]), approval("racks")])).toEqual([["Racks", "racks"]]);
});

test("what was merged counts as built, unless all of it was taken back", () => {
  const merge = { source: "s", targetRef: "main", target: "t" };
  const merged = { kind: "merged", detail: { ...merge, before: "b" } } as const;
  const dropped = { kind: "dropped", detail: {} } as const;
  expect(workStateOf([])).toBe("open");
  expect(workStateOf([merged, dropped])).toBe("merged");
  expect(workStateOf([merged, { kind: "reverted", detail: { ...merge, by: ["r"] } }])).toBe("open");
  expect(workStateOf([merged, { kind: "partly-reverted", detail: { ...merge, by: ["r"] } }])).toBe("merged");
  expect(workStateOf([dropped, { kind: "resumed", detail: {} }])).toBe("open");
});
