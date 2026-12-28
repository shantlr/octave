import { expect, test } from "vitest";
import { median, missedFrames, percentile, readWork, type TraceEvent } from "../../../tools/resize/measurements.ts";

const span = (name: string, ts: number, dur: number, tdur = dur, tid = 1): TraceEvent => ({ name, ph: "X", pid: 1, tid, ts, dur, tdur });
const main: TraceEvent = { name: "thread_name", ph: "M", pid: 1, tid: 1, ts: 0, args: { name: "CrRendererMain" } };

test("work inside something else counts once, and only on the main thread between the marks", () => {
  const events = [
    main,
    span("EventDispatch", 1000, 5000),
    // The script asked for the layout, so this is layout.
    span("Layout", 2000, 2000),
    span("UpdateLayoutTree", 2000, 500),
    span("Paint", 7000, 3000, 1000),
    span("Paint", 7000, 1000, 1000, 2),
    span("Layout", 20_000, 1000),
    span("RunTask", 1000, 9000),
  ];
  expect(readWork(events, 1000, 10_000)).toEqual({ script: 3, layout: 1.5, style: 0.5, paint: 1 });
});

test("frames", () => {
  expect(missedFrames([8.3, 8.4, 16.6, 25.1, 7.9], 8.33)).toBe(3);
  expect(percentile([5, 1, 4, 2, 3], 0.95)).toBe(5);
  expect(percentile(Array.from({ length: 100 }, (_, index) => index + 1), 0.95)).toBe(95);
  expect([median([3, 1, 2]), median([4, 1, 2, 3])]).toEqual([2, 2.5]);
});
