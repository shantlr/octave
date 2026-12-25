import type { ReviewSide, ReviewView } from "@octave/contracts";

/** Beyond this many differences in one place, that place counts as rewritten. Looking further would take too long and tell nobody more. */
const maxDistance = 1000;

/** One line on the screen. Numbers count from 1. A `pair` stands beside another line, or beside nothing. */
export interface Row {
  kind: "same" | "old" | "new" | "pair";
  original: number | null;
  current: number | null;
}

/** Lines without a change that are folded away. The key stays the same while the file does. */
export interface Gap {
  kind: "gap";
  key: string;
  count: number;
}

/** For each line of `before`, the line of `after` that it still is, or -1. Counts from 0. */
export function matchLines(before: readonly string[], after: readonly string[]) {
  const matches = new Int32Array(before.length).fill(-1);
  const compare = (beforeStart: number, beforeEnd: number, afterStart: number, afterEnd: number) => {
    let [a, aEnd, b, bEnd] = [beforeStart, beforeEnd, afterStart, afterEnd];
    while (a < aEnd && b < bEnd && before[a] === after[b]) matches[a++] = b++;
    while (a < aEnd && b < bEnd && before[aEnd - 1] === after[bEnd - 1]) matches[--aEnd] = --bEnd;
    if (a === aEnd || b === bEnd) return;
    const anchors = uniqueMatches(before, a, aEnd, after, b, bEnd);
    if (anchors.length === 0) return shortest(before, a, aEnd, after, b, bEnd, matches);
    for (const [anchorA, anchorB] of anchors) {
      compare(a, anchorA, b, anchorB);
      matches[anchorA] = anchorB;
      [a, b] = [anchorA + 1, anchorB + 1];
    }
    compare(a, aEnd, b, bEnd);
  };
  compare(0, before.length, 0, after.length);
  return matches;
}

/** Lines that are there exactly once on both sides, and in the same order. They keep a brace from matching a far one. */
function uniqueMatches(before: readonly string[], a: number, aEnd: number, after: readonly string[], b: number, bEnd: number) {
  const places = new Map<string, { inBefore: number; a: number; inAfter: number; b: number }>();
  for (let index = a; index < aEnd; index += 1) {
    const place = places.get(before[index]!);
    if (place) place.inBefore += 1;
    else places.set(before[index]!, { inBefore: 1, a: index, inAfter: 0, b: 0 });
  }
  for (let index = b; index < bEnd; index += 1) {
    const place = places.get(after[index]!);
    if (!place) continue;
    place.inAfter += 1;
    place.b = index;
  }
  const pairs = [...places.values()].filter(({ inBefore, inAfter }) => inBefore === 1 && inAfter === 1);

  // The longest run of pairs that rises on both sides. `tails[n]` is the lowest end of a run of n + 1 pairs.
  const tails: number[] = [];
  const previous: number[] = [];
  pairs.forEach((pair, index) => {
    let [low, high] = [0, tails.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]!]!.b < pair.b) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? tails[low - 1]! : -1;
    tails[low] = index;
  });
  const run: [number, number][] = [];
  for (let index = tails.at(-1) ?? -1; index !== -1; index = previous[index]!) run.push([pairs[index]!.a, pairs[index]!.b]);
  return run.reverse();
}

/** The fewest changes from one part to the other, after Myers. */
function shortest(before: readonly string[], a: number, aEnd: number, after: readonly string[], b: number, bEnd: number, matches: Int32Array) {
  const [countA, countB] = [aEnd - a, bEnd - b];
  const limit = Math.min(countA + countB, maxDistance);
  const middle = limit + 1;
  const furthest = new Int32Array(2 * middle + 1);
  const steps: Int32Array[] = [];
  for (let distance = 0; distance <= limit; distance += 1) {
    steps.push(furthest.slice(middle - distance - 1, middle + distance + 2));
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const isDown = diagonal === -distance || (diagonal !== distance && furthest[middle + diagonal - 1]! < furthest[middle + diagonal + 1]!);
      let x = isDown ? furthest[middle + diagonal + 1]! : furthest[middle + diagonal - 1]! + 1;
      while (x < countA && x - diagonal < countB && before[a + x] === after[b + x - diagonal]) x += 1;
      furthest[middle + diagonal] = x;
      if (x >= countA && x - diagonal >= countB) return trace(steps, countA, countB, (x, y) => (matches[a + x] = b + y));
    }
  }
}

/** Walks the way back, and reports each line that both sides share. */
function trace(steps: Int32Array[], x: number, y: number, onMatch: (x: number, y: number) => void) {
  for (let distance = steps.length - 1; distance >= 0; distance -= 1) {
    const step = steps[distance]!;
    const at = (diagonal: number) => step[diagonal + distance + 1]!;
    const diagonal = x - y;
    const isDown = diagonal === -distance || (diagonal !== distance && at(diagonal - 1) < at(diagonal + 1));
    const startX = distance === 0 ? 0 : isDown ? at(diagonal + 1) : at(diagonal - 1) + 1;
    while (x > startX) onMatch(--x, --y);
    if (distance === 0) return;
    if (isDown) y -= 1;
    else x -= 1;
  }
}

/** All lines of a file in the order of a view. Without lines on a side, that side is not shown. */
export function buildRows(before: readonly string[] | undefined, after: readonly string[] | undefined, view: ReviewView): Row[] {
  const plain = (lines: readonly string[], side: ReviewSide) => lines.map((_, index): Row => ({ kind: "same", original: side === "original" ? index + 1 : null, current: side === "current" ? index + 1 : null }));
  if (view === "current") return plain(after ?? [], "current");
  // There is nothing to compare with, so nothing is marked as a change.
  if (!before || !after) return before ? plain(before, "original") : plain(after ?? [], "current");

  const matches = matchLines(before, after);
  const rows: Row[] = [];
  let [a, b] = [0, 0];
  while (a < before.length || b < after.length) {
    const [startA, startB] = [a, b];
    while (a < before.length && matches[a] === -1) a += 1;
    const next = a < before.length ? matches[a]! : after.length;
    b = next;
    if (view === "unified") {
      for (let line = startA; line < a; line += 1) rows.push({ kind: "old", original: line + 1, current: null });
      for (let line = startB; line < b; line += 1) rows.push({ kind: "new", original: null, current: line + 1 });
    } else {
      for (let line = 0; line < Math.max(a - startA, b - startB); line += 1) rows.push({ kind: "pair", original: startA + line < a ? startA + line + 1 : null, current: startB + line < b ? startB + line + 1 : null });
    }
    if (a < before.length) rows.push({ kind: "same", original: ++a, current: ++b });
  }
  return rows;
}

export function countChanges(rows: readonly Row[]) {
  let [added, removed] = [0, 0];
  for (const { kind, original, current } of rows) {
    if (kind === "same") continue;
    if (current !== null) added += 1;
    if (original !== null) removed += 1;
  }
  return { added, removed };
}

const context = 4;
/** Folding fewer lines than this away saves no space. */
const leastFolded = 6;

/** Folds what is far from every change and from every line that has to stay. */
export function foldRows(rows: readonly Row[], isKept: (row: Row) => boolean, unfolded: ReadonlySet<string>): (Row | Gap)[] {
  const isNear = new Uint8Array(rows.length);
  rows.forEach((row, index) => {
    // A line with only one side was compared with nothing, so nobody knows that it is unchanged.
    if (row.kind !== "same" || row.original === null || row.current === null || isKept(row)) isNear.fill(1, Math.max(0, index - context), index + context + 1);
  });
  const result: (Row | Gap)[] = [];
  for (let index = 0; index < rows.length; ) {
    let end = index;
    while (end < rows.length && isNear[end] === 0) end += 1;
    const key = String(end === rows.length ? "end" : rows[end]!.current);
    if (end - index >= leastFolded && !unfolded.has(key)) result.push({ kind: "gap", key, count: end - index });
    else result.push(...rows.slice(index, end));
    if (end < rows.length) result.push(rows[end]!);
    index = end + 1;
  }
  return result;
}

export interface LineRange {
  side: ReviewSide;
  start: number;
  end: number;
}

const numberOn = (row: Row | Gap | undefined, side: ReviewSide) => (row && row.kind !== "gap" ? row[side] : null);

/** The lines between two rows, on one side only. In a unified view, the first row decides unless both sides have it. */
export function rangeBetween(rows: readonly (Row | Gap)[], anchor: number, head: number, fixedSide?: ReviewSide): LineRange | undefined {
  const start = rows[anchor];
  const side = fixedSide ?? (numberOn(start, "current") === null ? "original" : numberOn(start, "original") !== null && numberOn(rows[head], "current") === null ? "original" : "current");
  let range: LineRange | undefined;
  for (let index = Math.min(anchor, head); index <= Math.max(anchor, head); index += 1) {
    const line = numberOn(rows[index], side);
    if (line !== null) range = { side, start: range?.start ?? line, end: line };
  }
  return range;
}

export const isInRange = (row: Row, range: LineRange | undefined) => range !== undefined && row[range.side] !== null && row[range.side]! >= range.start && row[range.side]! <= range.end;
