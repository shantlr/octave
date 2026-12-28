import type { Commit, CommitBranch } from "@octave/contracts";

type GraphCommit = Pick<Commit, "hash" | "parents">;
type GraphBranch = Pick<CommitBranch, "ref" | "tip" | "isRemote" | "isDefault">;

export interface GraphNode {
  lane: number;
  color: string;
}

/** From a commit down to one of its parents. It leaves the lane of the commit right below it, and enters that of the parent right above it. */
export interface GraphLine {
  child: string;
  parent: string;
  isFirstParent: boolean;
  from: number;
  /** The row of the parent. One below the last row when that is not loaded. */
  to: number;
  fromLane: number;
  lane: number;
  toLane: number;
  color: string;
}

export interface GraphLayout {
  nodes: Map<string, GraphNode>;
  lines: GraphLine[];
  /** How many there are next to each other. */
  lanes: number;
}

const mainColor = "#5945b6";
const remoteColor = "#426498";
const colors = ["#008477", "#bd601b", "#a33d73", "#5f7a1c", "#8a5fb0", "#a8432f"];

/** Commits that follow each other by first parent and share a lane, or no commit at all when only a line to a second parent needs one. */
interface Track {
  rows: number[];
  color: string;
  isRemote: boolean;
  /** Undefined until it has a place. Any whole number, with the main branch at 0. */
  lane: number | undefined;
  span: Span;
}

/** What one line covers. A gap has the number of the row above it. Without a track, it goes straight from one lane to another in a single gap. */
interface Span {
  from: number;
  to: number;
  top: Track | undefined;
  track: Track | undefined;
  bottom: Track | undefined;
}

/**
 * Gives each branch a lane of its own for as long as it is in view, and picks the lanes that make lines cross the least.
 * `commits` has children before parents. The branch with the ref `center` is the one that the others stand around.
 */
export function layoutGraph(commits: readonly GraphCommit[], branches: readonly GraphBranch[], center?: string): GraphLayout {
  const rowOf = new Map(commits.map(({ hash }, row) => [hash, row]));
  const tracks: Track[] = [];
  const trackOf: Track[] = [];
  const end = commits.length;

  const follow = (start: number | undefined, color: string, isRemote = false) => {
    if (start === undefined || trackOf[start]) return;
    const track: Track = { rows: [], color, isRemote, lane: undefined, span: { from: start, to: start, top: undefined, track: undefined, bottom: undefined } };
    track.span.track = track;
    let row: number | undefined = start;
    while (row !== undefined && !trackOf[row]) {
      trackOf[row] = track;
      track.rows.push(row);
      const parent: string | undefined = commits[row]!.parents[0];
      if (parent === undefined) {
        track.span.to = row;
        break;
      }
      row = rowOf.get(parent);
      track.span.to = row ?? end;
      track.span.bottom = row === undefined ? undefined : trackOf[row] === track ? undefined : trackOf[row];
    }
    tracks.push(track);
  };

  const locals = branches.filter(({ isRemote, isDefault }) => !isRemote && !isDefault);
  const colorOf = (branch: GraphBranch) => (branch.isDefault ? mainColor : branch.isRemote ? remoteColor : colors[locals.indexOf(branch) % colors.length]!);
  // An older tip first, so that work which continues it gets a line of its own above it.
  const byAge = (list: readonly GraphBranch[]) => list.filter(({ tip }) => rowOf.has(tip)).sort((one, other) => rowOf.get(other.tip)! - rowOf.get(one.tip)!);
  const middle = branches.find(({ ref, tip }) => ref === center && rowOf.has(tip)) ?? branches.find(({ isDefault, tip }) => isDefault && rowOf.has(tip));
  for (const branch of [...(middle ? [middle] : []), ...byAge(locals), ...byAge(branches.filter(({ isDefault }) => isDefault)), ...byAge(branches.filter(({ isRemote }) => isRemote))]) follow(rowOf.get(branch.tip), colorOf(branch), branch.isRemote);

  // Work whose branch is gone is still there below its merge.
  const steady = (hash: string) => colors[Number.parseInt(hash.slice(0, 6), 16) % colors.length]!;
  commits.forEach(({ hash, parents }, row) => {
    follow(row, steady(hash));
    for (const parent of parents.slice(1)) follow(rowOf.get(parent), steady(parent));
  });

  const spans = tracks.map(({ span }) => span);
  const drawn: { child: number; parent: string; isFirstParent: boolean; span: Span; from: number; to: number; color: string }[] = [];
  const crossLines: Track[] = [];
  // From below, so a branch that was merged twice is attached to the merge next to its tip.
  for (let row = end - 1; row >= 0; row -= 1) {
    const [first, ...others] = [...new Set(commits[row]!.parents)];
    const own = trackOf[row]!;
    if (first !== undefined) drawn.push({ child: row, parent: first, isFirstParent: true, span: own.span, from: row, to: rowOf.get(first) ?? end, color: own.color });
    for (const parent of others) {
      const to = rowOf.get(parent) ?? end;
      const target = trackOf[to];
      const add = (span: Span, color: string) => drawn.push({ child: row, parent, isFirstParent: false, span, from: row, to, color });
      if (target && target !== own && target.rows[0] === to && !target.span.top) {
        Object.assign(target.span, { from: row, top: own });
        add(target.span, target.color);
      } else if (target && to === row + 1) {
        const span: Span = { from: row, to, top: own, track: undefined, bottom: target };
        spans.push(span);
        add(span, target.color);
      } else {
        const color = target?.color ?? steady(parent);
        const track: Track = { rows: [], color, isRemote: false, lane: undefined, span: { from: row, to, top: own, track: undefined, bottom: target } };
        track.span.track = track;
        crossLines.push(track);
        spans.push(track.span);
        add(track.span, color);
      }
    }
  }

  const [first] = tracks;
  if (!first) return { nodes: new Map(), lines: [], lanes: 0 };
  place(first, [...tracks, ...crossLines], spans, end);

  const used = [...new Set([...tracks, ...crossLines].map(({ lane }) => lane!))].sort((one, other) => one - other);
  const position = new Map(used.map((lane, index) => [lane, index]));
  const laneOf = (track: Track) => position.get(track.lane!)!;
  return {
    nodes: new Map(commits.map(({ hash }, row) => [hash, { lane: laneOf(trackOf[row]!), color: trackOf[row]!.color }])),
    lines: drawn.map(({ child, parent, isFirstParent, span, from, to, color }) => {
      const fromLane = laneOf(trackOf[child]!);
      const toLane = to < end ? laneOf(trackOf[to]!) : laneOf(span.track!);
      return { child: commits[child]!.hash, parent, isFirstParent, from, to, fromLane, lane: span.track ? laneOf(span.track) : toLane, toLane, color };
    }),
    lanes: used.length,
  };
}

/** Where a line is at both ends of a gap. Undefined while one of them has no place. */
function lanesIn({ from, to, top, track, bottom }: Span, gap: number): [number, number] | undefined {
  const upper = (gap === from && top) || track;
  const lower = (gap === to - 1 && bottom) || track;
  return upper?.lane === undefined || lower?.lane === undefined ? undefined : [upper.lane, lower.lane];
}

/** More rows than this get no second look, which would take too long. */
const maxRefined = 1500;

function place(center: Track, tracks: Track[], spans: Span[], end: number) {
  /** The lines in each gap, and those that change their lane there. */
  const inGap: Span[][] = Array.from({ length: end }, () => []);
  const bends: Span[][] = Array.from({ length: end }, () => []);
  const attached = new Map<Track, Span[]>(tracks.map((track) => [track, []]));
  for (const span of spans) {
    for (let gap = span.from; gap < span.to; gap += 1) inGap[gap]!.push(span);
    if (span.top) bends[span.from]!.push(span);
    if (span.bottom && !(span.top && span.to - 1 === span.from)) bends[span.to - 1]!.push(span);
    for (const track of new Set([span.track, span.top, span.bottom])) if (track) attached.get(track)!.push(span);
  }

  const crosses = (one: Span, other: Span, gap: number) => {
    if (one === other) return 0;
    const [first, second] = [lanesIn(one, gap), lanesIn(other, gap)];
    return first && second && (first[0] - second[0]) * (first[1] - second[1]) < 0 ? 1 : 0;
  };
  const crossings = (span: Span) => {
    let count = 0;
    for (let gap = span.from; gap < span.to; gap += 1) {
      const isBent = (gap === span.from && span.top) || (gap === span.to - 1 && span.bottom);
      for (const other of (isBent ? inGap : bends)[gap]!) count += crosses(span, other, gap);
    }
    return count;
  };

  // Rows have even numbers and the gaps between them odd ones, so one line can end right where the next one starts.
  const covers = ({ span: { from, to, top, bottom } }: Track) => [top ? 2 * from + 1 : 2 * from, bottom ? 2 * to - 1 : 2 * to] as const;
  const lanes = new Map<number, Set<Track>>();
  const isFree = (track: Track, lane: number) => {
    const [from, to] = covers(track);
    for (const other of lanes.get(lane) ?? []) {
      const [start, stop] = covers(other);
      if (from <= stop && start <= to) return false;
    }
    return true;
  };
  const put = (track: Track, lane: number) => {
    track.lane = lane;
    if (!lanes.has(lane)) lanes.set(lane, new Set());
    lanes.get(lane)!.add(track);
  };
  const cost = (track: Track, lane: number) => {
    track.lane = lane;
    const { top, bottom } = track.span;
    const reach = [top, bottom].reduce((sum, other) => sum + (other?.lane === undefined ? 0 : Math.abs(lane - other.lane)), 0);
    // A crossing weighs more than any detour. Otherwise short and near the middle, and rather on the right.
    return attached.get(track)!.reduce((sum, span) => sum + crossings(span), 0) * 1000 + reach + Math.abs(lane) / 10 + (lane < 0 ? 0.05 : 0);
  };
  const putBest = (track: Track) => {
    const taken = [...lanes].filter(([, there]) => there.size > 0).map(([lane]) => lane);
    let best = { lane: 0, cost: Infinity };
    for (let lane = Math.min(...taken) - 1; lane <= Math.max(...taken) + 1; lane += 1) {
      if (!isFree(track, lane)) continue;
      const found = cost(track, lane);
      if (found < best.cost) best = { lane, cost: found };
    }
    put(track, best.lane);
  };

  put(center, 0);
  // The longest are next to the middle. What a fetch brings comes later, so the rest stays where it was.
  const rank = ({ rows, isRemote }: Track) => (rows.length === 0 ? 2 : isRemote ? 1 : 0);
  const order = tracks.filter((track) => track !== center).sort((one, other) => rank(one) - rank(other) || other.rows.length - one.rows.length || one.span.from - other.span.from);
  for (const track of order) {
    // First what it stands on.
    const waiting: Track[] = [];
    for (let next: Track | undefined = track; next && next.lane === undefined; next = next.span.bottom) waiting.push(next);
    for (const next of waiting.reverse()) putBest(next);
  }
  if (end > maxRefined) return;
  // Now that everything has a place, some of the first ones may have a better one.
  for (let pass = 0; pass < 2; pass += 1) {
    for (const track of order) {
      lanes.get(track.lane!)!.delete(track);
      putBest(track);
    }
  }
}

/** Everything that led to a commit, and the part of it that is the branch itself. */
export function traceBranch(commits: readonly GraphCommit[], tip: string) {
  const parentsOf = new Map(commits.map(({ hash, parents }) => [hash, parents]));
  const direct = new Set<string>();
  for (let hash: string | undefined = tip; hash !== undefined && parentsOf.has(hash) && !direct.has(hash); hash = parentsOf.get(hash)![0]) direct.add(hash);
  const reached = new Set<string>();
  const waiting = [tip];
  for (let hash = waiting.pop(); hash !== undefined; hash = waiting.pop()) {
    if (reached.has(hash) || !parentsOf.has(hash)) continue;
    reached.add(hash);
    waiting.push(...parentsOf.get(hash)!);
  }
  return { direct, reached };
}
