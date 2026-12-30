import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { explainFailure, launchStages, LaunchWatch, type LaunchStage } from "../src/main/startup.ts";

beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] }));
afterEach(() => vi.useRealTimers());

function follow() {
  const stalled: LaunchStage[] = [];
  const stages: LaunchStage[] = [];
  const watch = new LaunchWatch({ patience: 1000, onStage: (stage) => stages.push(stage), onStalled: (stage) => stalled.push(stage) });
  return { watch, stalled, stages };
}

test("a slow launch that goes on may take longer than the limit", () => {
  const { watch, stalled, stages } = follow();
  for (let step = 1; step <= 10; step += 1) {
    watch.progress("storage", step);
    vi.advanceTimersByTime(900);
  }
  for (const stage of ["services", "recovery", "window", "workspace"] as const) {
    watch.progress(stage, 20);
    vi.advanceTimersByTime(900);
  }
  expect(watch.succeed()).toBe(true);
  vi.advanceTimersByTime(10_000);
  expect(stalled).toEqual([]);
  expect(stages).toEqual(launchStages);
});

test("without progress, a launch fails at the last known stage, and the same report again is no progress", () => {
  const { watch, stalled } = follow();
  watch.progress("recovery", 7);
  for (let count = 0; count < 20; count += 1) {
    vi.advanceTimersByTime(100);
    watch.progress("recovery", 7);
    watch.progress("recovery", 6);
    // From before, on its way for long.
    watch.progress("storage", 50);
  }
  expect(stalled).toEqual(["recovery"]);
  expect(watch.state).toBe("failed");
});

test("a silent core fails, and nothing that comes later changes that", () => {
  const { watch, stalled, stages } = follow();
  vi.advanceTimersByTime(1100);
  expect(stalled).toEqual(["core"]);
  watch.progress("workspace");
  expect([watch.succeed(), watch.fail(), watch.state, watch.stage]).toEqual([false, false, "failed", "core"]);
  vi.advanceTimersByTime(10_000);
  expect(stalled).toEqual(["core"]);
  expect(stages).toEqual(["core"]);
});

test("time in which the computer slept does not count", () => {
  const { watch, stalled } = follow();
  vi.advanceTimersByTime(500);
  // The clock went on, and no timer ran.
  const now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now + 3_600_000);
  vi.advanceTimersByTime(100);
  clock.mockRestore();
  expect(stalled).toEqual([]);
  expect(watch.state).toBe("starting");
});

test("after a launch is usable or the person quits, nothing is watched", () => {
  const { watch, stalled } = follow();
  watch.close();
  expect(vi.getTimerCount()).toBe(0);
  expect(watch.succeed()).toBe(false);
  expect(stalled).toEqual([]);
});

test("every failure says something a person can use", () => {
  for (const stage of launchStages) expect(explainFailure({ stalled: stage })).toContain("Open Octave again");
  expect(explainFailure({ code: "database-in-use" })).toContain("Another Octave");
  expect(explainFailure({ code: "migration-failed" })).toContain("migration-failed");
});
