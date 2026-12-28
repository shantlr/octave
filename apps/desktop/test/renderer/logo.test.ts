// @vitest-environment jsdom
import { expect, test } from "vitest";
import { recovered } from "../../src/renderer/logo/activity.ts";

test("Eureka needs a newly completed, successful retry after a clear failure", () => {
  const failed = { id: "first", command: "test", output: "", started: 1, ended: 3, exitCode: 1, afterEntryId: "entry" };
  const passed = { ...failed, id: "retry", started: 4, ended: 5, exitCode: 0 };
  expect(recovered([failed], [failed, passed])).toBe(true);
  expect(recovered([], [passed])).toBe(false);
  expect(recovered([failed, passed], [failed, passed])).toBe(false);
  expect(recovered([failed], [failed, { ...passed, command: "other" }])).toBe(false);
  expect(recovered([failed], [failed, { ...passed, started: 2 }])).toBe(false);
  expect(recovered([failed], [failed, { ...passed, exitCode: 2 }])).toBe(false);
  expect(recovered([failed, passed], [failed, passed, { ...passed, id: "again", started: 6, ended: 7 }])).toBe(false);
});
