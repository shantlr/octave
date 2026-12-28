import { setTimeout as wait } from "node:timers/promises";
import type { CDPSession, Page } from "@playwright/test";
import { missedFrames, percentile, readWork, type TraceEvent, type Work } from "./measurements.ts";
import type { Octave } from "./octave.ts";

/** Milliseconds. Counted drags are shorter, because renders for each commit do not depend on the speed. */
export const drag = { time: 1000, countedTime: 400, moveEvery: 8, y: 420 };

export interface DragResult extends Work {
  frames: number;
  /** Milliseconds between two frames. */
  median: number;
  p95: number;
  longest: number;
  missed: number;
  /** Everything above, for each frame. */
  work: number;
  /** Widths that reached the screen. */
  widths: number;
}

export interface RenderResult {
  commits: number;
  renders: number;
  /** The components that rendered most, with how often. */
  components: Record<string, number>;
}

interface Probe {
  frames: number[];
  widths: Set<string | null>;
  isRunning: boolean;
  counts: Record<string, number> | undefined;
  commits: number;
}
type Page_ = { probe: Probe; performance: { mark(name: string): void }; requestAnimationFrame(work: (time: number) => void): void; document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null } };

/**
 * React tells its developer tools about each commit, in a production build too. It counts only when asked, because walking the tree takes time.
 * The rule is the one of React DevTools: a component rendered when its fiber did work, and a subtree is as before when its first child is the same.
 */
export const installProbe = `(() => {
  const probe = (globalThis.probe = { frames: [], widths: new Set(), isRunning: false, counts: undefined, commits: 0 });
  const nameOf = ({ type }) => { const inner = type?.type ?? type?.render ?? type; return inner?.displayName || inner?.name || "unnamed"; };
  const visit = (fiber, before) => {
    if ([0, 1, 11, 14, 15].includes(fiber.tag) && (!before || fiber.flags & 1)) { const name = nameOf(fiber); probe.counts[name] = (probe.counts[name] ?? 0) + 1; }
    if (before && fiber.child === before.child) return;
    for (let child = fiber.child; child; child = child.sibling) if (child !== child.alternate) visit(child, child.alternate);
  };
  globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { isDisabled: false, supportsFiber: true, renderers: new Map(), inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) { if (!probe.counts) return; probe.commits += 1; visit(root.current, root.current.alternate); } };
})()`;

const handleOf = (page: Page, label: string) => page.getByRole("separator", { name: label, exact: true });

/** The time between frames while nothing happens. */
export async function readRefresh(page: Page) {
  const times = (await page.evaluate("new Promise((resolve) => { const times = []; const next = (time) => times.push(time) < 61 ? requestAnimationFrame(next) : resolve(times); requestAnimationFrame(next); })")) as number[];
  return percentile(intervalsOf(times), 0.5);
}

const intervalsOf = (times: number[]) => times.slice(1).map((time, index) => time - times[index]!);

/** Moves at a steady speed. The place follows from the clock, so a late event skips ahead as a hand would. */
async function move(input: CDPSession, from: number, to: number, time: number) {
  const sent: Promise<unknown>[] = [];
  const start = performance.now();
  for (let share = 0; share < 1; ) {
    share = Math.min(1, (performance.now() - start) / time);
    sent.push(input.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from + (to - from) * share, y: drag.y, button: "left", buttons: 1 }));
    await wait(drag.moveEvery);
  }
  await Promise.all(sent);
}

interface Leg {
  label: string;
  from: number;
  to: number;
  /** What the handle has to say at the end. */
  expected: number;
}

async function dragOnce({ page }: Octave, input: CDPSession, { label, from, to, expected }: Leg, mode: "time" | "count") {
  await input.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from, y: drag.y });
  await input.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from, y: drag.y, button: "left", buttons: 1, clickCount: 1 });
  await page.evaluate(
    ({ selector, isCounting }) => {
      const { probe, performance, requestAnimationFrame, document } = globalThis as unknown as Page_;
      const handle = document.querySelector(selector)!;
      Object.assign(probe, { frames: [], widths: new Set(), isRunning: true, commits: 0, counts: isCounting ? {} : undefined });
      const frame = (time: number) => {
        if (!probe.isRunning) return;
        probe.frames.push(time);
        probe.widths.add(handle.getAttribute("aria-valuenow"));
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      performance.mark("resize-start");
    },
    { selector: `[role=separator][aria-label="${label}"]`, isCounting: mode === "count" },
  );
  await move(input, from, to, mode === "time" ? drag.time : drag.countedTime);
  const result = await page.evaluate(() => {
    const { probe, performance } = globalThis as unknown as Page_;
    probe.isRunning = false;
    performance.mark("resize-end");
    const { frames, widths, counts, commits } = probe;
    probe.counts = undefined;
    return { frames, widths: widths.size, counts: counts ?? {}, commits };
  });
  await input.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to, y: drag.y, button: "left", clickCount: 1 });
  const reached = Number(await handleOf(page, label).getAttribute("aria-valuenow"));
  if (Math.abs(reached - expected) > 1) throw new Error(`${label} ended at ${reached} instead of ${expected}`);
  return result;
}

/** Electron writes its own traces in a binary format. The protocol of the developer tools still has JSON. */
async function readTrace(input: CDPSession) {
  const ended = new Promise<string>((resolve) => input.once("Tracing.tracingComplete", ({ stream }) => resolve(stream!)));
  await input.send("Tracing.end");
  const handle = await ended;
  const parts: Buffer[] = [];
  for (let isLast = false; !isLast; ) {
    const { data, eof, base64Encoded } = await input.send("IO.read", { handle, size: 1 << 20 });
    parts.push(Buffer.from(data, base64Encoded ? "base64" : "utf8"));
    isLast = eof;
  }
  await input.send("IO.close", { handle });
  return (JSON.parse(Buffer.concat(parts).toString("utf8")) as { traceEvents: TraceEvent[] }).traceEvents;
}

/** One drag to the right and one back. Times and renders come from drags of their own, because counting takes time. */
export async function measureHandle(octave: Octave, refresh: number, { label, distance, grows }: { label: string; distance: number; grows: "right" | "left" }) {
  const { page } = octave;
  const input = await page.context().newCDPSession(page);
  const box = (await handleOf(page, label).boundingBox())!;
  const at = box.x + box.width / 2;
  const width = Number(await handleOf(page, label).getAttribute("aria-valuenow"));
  const end = width + distance;
  const far = at + (grows === "right" ? distance : -distance);
  const legs: Leg[] = [{ label, from: at, to: far, expected: end }, { label, from: far, to: at, expected: width }];

  await input.send("Tracing.start", { transferMode: "ReturnAsStream", streamFormat: "json", traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink.user_timing"], excludedCategories: ["*"] } });
  const timed: Awaited<ReturnType<typeof dragOnce>>[] = [];
  for (const leg of legs) timed.push(await dragOnce(octave, input, leg, "time"));
  const traceEvents = await readTrace(input);
  const marks = (name: string) => traceEvents.filter((event) => event.name === name && event.ph !== "E").map(({ ts }) => ts).sort((a, b) => a - b);
  const [starts, ends] = [marks("resize-start"), marks("resize-end")];
  if (starts.length !== 2 || ends.length !== 2) throw new Error("The trace does not have both drags");

  const counted: Awaited<ReturnType<typeof dragOnce>>[] = [];
  for (const leg of legs) counted.push(await dragOnce(octave, input, leg, "count"));
  await input.detach();

  return legs.map((leg, index) => {
    const { frames, widths } = timed[index]!;
    const intervals = intervalsOf(frames);
    const work = readWork(traceEvents, starts[index]!, ends[index]!);
    const { counts, commits } = counted[index]!;
    const share = (value: number) => value / intervals.length;
    return {
      direction: leg.to > leg.from ? ("right" as const) : ("left" as const),
      time: { frames: intervals.length, median: percentile(intervals, 0.5), p95: percentile(intervals, 0.95), longest: Math.max(...intervals), missed: missedFrames(intervals, refresh), widths, style: share(work.style), layout: share(work.layout), paint: share(work.paint), script: share(work.script), work: share(work.style + work.layout + work.paint + work.script) } satisfies DragResult,
      renders: { commits, renders: Object.values(counts).reduce((sum, count) => sum + count, 0), components: Object.fromEntries(Object.entries(counts).sort(([, a], [, b]) => b - a).slice(0, 12)) } satisfies RenderResult,
    };
  });
}
