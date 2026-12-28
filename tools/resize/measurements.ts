export interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  /** Microseconds. */
  ts: number;
  dur?: number;
  /** What the thread worked of `dur`. Other programs do not add to it. */
  tdur?: number;
  args?: { name?: string };
}

export interface Work {
  /** Milliseconds of processor time. */
  style: number;
  layout: number;
  paint: number;
  script: number;
}

const kinds: Record<string, keyof Work> = {
  UpdateLayoutTree: "style",
  Layout: "layout",
  PrePaint: "paint",
  Paint: "paint",
  Layerize: "paint",
  Commit: "paint",
  EventDispatch: "script",
  FunctionCall: "script",
  FireAnimationFrame: "script",
  RunMicrotasks: "script",
};

/**
 * Time on the main thread of every page and preview between two moments. What runs inside something else counts only there,
 * so a layout that a script forces is layout and not script.
 */
export function readWork(events: TraceEvent[], from: number, to: number): Work {
  const total: Work = { style: 0, layout: 0, paint: 0, script: 0 };
  const threads = new Set(events.filter(({ name, args }) => name === "thread_name" && args?.name === "CrRendererMain").map(({ pid, tid }) => `${pid}/${tid}`));
  const spans = events.filter(({ name, ph, pid, tid, ts }) => ph === "X" && kinds[name] && ts >= from && ts < to && threads.has(`${pid}/${tid}`));
  for (const own of Map.groupBy(spans, ({ pid, tid }) => `${pid}/${tid}`).values()) {
    own.sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
    const open: { end: number; kind: keyof Work }[] = [];
    for (const { name, ts, dur = 0, tdur = dur } of own) {
      while (open.length > 0 && open.at(-1)!.end <= ts) open.pop();
      const kind = kinds[name]!;
      total[kind] += tdur / 1000;
      if (open.length > 0) total[open.at(-1)!.kind] -= tdur / 1000;
      open.push({ end: ts + dur, kind });
    }
  }
  return total;
}

export function percentile(values: number[], share: number) {
  if (values.length === 0) return NaN;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)]!;
}

export const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** A frame that took the time of three was drawn once and missed twice. */
export const missedFrames = (intervals: number[], refresh: number) => intervals.reduce((sum, interval) => sum + Math.max(0, Math.round(interval / refresh) - 1), 0);
