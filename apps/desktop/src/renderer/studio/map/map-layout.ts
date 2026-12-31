import { screenSizes } from "@octave/contracts";
import { versionsOf, type MapLink, type MapModel, type MapScreen } from "./map-model.ts";

/** In the pixels of the pages, at the scale 1. Names and arrows keep their size on the window, so the space between screens depends on the scale. */
export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Camera extends Point {
  scale: number;
}

/** Between two versions of a screen, and around all of them. */
export const between = 160;
export const frame = { left: 130, right: 60, top: 60, bottom: 150 } as const;
/** Small pictures of what was set aside. */
export const thumb = { gap: 40, scale: 0.25, between: 18, perRow: 3 } as const;
/** Above a screen, its earlier version. */
export const beforeGap = 160;
export const scales = { least: 0.02, tiny: 0.2, small: 0.09, bare: 0.07, mid: 0.35, near: 0.75, most: 2 } as const;
/** Further in than this, the space keeps its size on the window, so neighbors stay near. */
const full = 0.24;
const space = 320;
const rows = 700;
const { width: pageWidth } = screenSizes.desktop;
/** The names of a phone need some room as well. */
const leastColumn = 620;

export type Level = "far" | "mid" | "near";
export const levelOf = (scale: number): Level => (scale < scales.mid ? "far" : scale < scales.near ? "mid" : "near");

/** What the layout has to know about the words and the choices of a person. */
export interface LayoutOptions {
  /** By screen: a headline and a sentence that stand above it. */
  words?: ReadonlyMap<string, readonly [string, string]>;
  /** Screens that show everything that was set aside. */
  opened?: ReadonlySet<string>;
}

export const isGrouped = (screen: MapScreen) => versionsOf(screen).length > 1;
/** Where one of the versions begins, counted from the first one. */
export const versionTop = (screen: MapScreen, index: number) => index * (screen.size.height + between);

/** Where the screen or the frame around its versions ends. */
export function footOf(screen: MapScreen) {
  const count = versionsOf(screen).length;
  return count > 1 ? versionTop(screen, count) - between + frame.bottom : screen.size.height;
}

export const thumbSize = ({ size }: MapScreen): Size => ({ width: size.width * thumb.scale, height: size.height * thumb.scale });

/** How many small pictures are shown, and how much room they take. */
export function thumbsOf(screen: MapScreen, isOpen: boolean) {
  const count = screen.aside.length;
  const perRow = screen.device === "phone" ? 4 : thumb.perRow;
  const shown = isOpen ? count : Math.min(count, perRow);
  const lines = Math.ceil(shown / perRow);
  const { width, height } = thumbSize(screen);
  return {
    shown,
    more: count - perRow,
    height: lines === 0 ? 0 : thumb.gap + lines * (height + thumb.between) - thumb.between,
    at: (index: number): Point => ({ x: (index % perRow) * (width + thumb.between), y: footOf(screen) + thumb.gap + Math.floor(index / perRow) * (height + thumb.between) }),
    moreAt: { x: perRow * (width + thumb.between), y: footOf(screen) + thumb.gap },
  };
}

const heightOf = (screen: MapScreen, { opened }: LayoutOptions) => footOf(screen) + thumbsOf(screen, opened?.has(screen.id) === true).height;

/** Everything else that was told is in the review. */
const wordLines = 6;
/** Room for the words above a screen. The full ones only come further in, and their room grows before they do, so nothing jumps. */
function wordRoom(screen: MapScreen, scale: number, { words }: LayoutOptions, wide: number | undefined) {
  const width = Math.min(440, (wide ?? screen.size.width * 0.87) * Math.max(scale, scales.tiny));
  const lines = (text: string) => Math.ceil((text.length * 7.2) / width);
  const told = words?.get(screen.id);
  const all = 95 + (wide === undefined ? 0 : 31) + Math.min(2, lines(screen.purpose)) * 17 + (told ? 10 + Math.min(wordLines, lines(told[0]) + lines(told[1])) * 20 : 0);
  return 96 + (all - 96) * Math.max(0, Math.min(1, (scale - 0.15) / 0.05));
}

export interface Layout {
  scale: number;
  /** The upper left corner of each screen. */
  at: ReadonlyMap<string, Point>;
  /** By phone: how wide the words above it can be. They would be a column of single words otherwise, and nothing stands beside them. */
  wide: ReadonlyMap<string, number>;
  /** By screen: the space that its words need above it, on the window. */
  words: ReadonlyMap<string, number>;
  /** The upper edge of the first screen in each lane. */
  lanes: readonly number[];
  /** The space after each column. */
  gaps: readonly number[];
  /** Where each column begins. */
  columns: readonly number[];
  bounds: { x: number; y: number; width: number; height: number };
}

const letter = (scale: number) => (scale < scales.tiny ? 10 : 12) * 0.6;
const widest = (text: string) => Math.max(0, ...text.split(" ").map((word) => word.length));

/** The place of everything at one scale. */
export function layoutMap(model: MapModel, options: LayoutOptions, scale: number): Layout {
  const close = Math.min(1, full / scale);
  const readable = Math.max(scale, scales.small);
  const columnOf = new Map<string, number>();
  for (const chain of model.chains) chain.screens.forEach((id, index) => columnOf.set(id, chain.column + index));
  const count = Math.max(1, ...[...columnOf.values()].map((column) => column + 1));
  const inColumn = Array.from({ length: count }, (_, column) => model.screens.filter(({ id }) => columnOf.get(id) === column));

  // The longest word on an arrow has to fit, and all of its words in a few lines. Further out, these names are hidden.
  const gaps = inColumn.map((_, column) => {
    const texts = model.links.filter(({ from, to, kind }) => (kind === "right" ? columnOf.get(to) === column + 1 : columnOf.get(from) === column));
    const isShared = texts.some(({ kind }) => kind === "down" || kind === "side");
    const needed = Math.max(0, ...texts.map(({ text }) => Math.max(widest(text), text.length / (isShared ? 2 : 3)))) * letter(scale) + 20;
    return Math.max(200, needed / Math.max(scale, scales.bare), space * close);
  });
  const columns: number[] = [];
  let x = 0;
  inColumn.forEach((screens, column) => {
    const isFramed = screens.some(isGrouped);
    if (isFramed) x += frame.left;
    columns.push(x);
    x += Math.max(leastColumn, ...screens.map(({ size }) => size.width)) + (isFramed ? frame.right : 0) + gaps[column]!;
  });

  const wide = new Map<string, number>();
  for (const { column, screens, parent } of model.chains) {
    if (parent !== undefined) continue;
    screens.forEach((id, index) => {
      const place = column + index;
      if (model.find(id)!.device === "phone") wide.set(id, Math.max(...inColumn[place]!.map(({ size }) => size.width), leastColumn) + gaps[place]! * 0.6);
    });
  }
  const words = new Map(model.screens.map((screen) => [screen.id, wordRoom(screen, scale, options, wide.get(screen.id))]));

  const at = new Map<string, Point>();
  const lanes: number[] = [];
  const roomAbove = (screen: MapScreen) => Math.max(230, rows * close, words.get(screen.id)! / readable) + (isGrouped(screen) ? frame.top : 0);
  let end: number | undefined;
  model.lanes.forEach((_, lane) => {
    const own = model.chains.filter((chain) => chain.lane === lane);
    const first = own.filter(({ parent }) => parent === undefined).flatMap(({ screens }) => screens.map((id) => model.find(id)!));
    const top = end === undefined ? 0 : end + Math.max(230, rows * close, ...first.map(roomAbove));
    lanes.push(top);
    const bottoms: number[] = [];
    for (const chain of own) {
      const screens = chain.screens.map((id) => model.find(id)!);
      // What hangs beneath a screen only makes room in its own columns.
      const y = chain.parent === undefined ? top : Math.max(...screens.map((screen, index) => (bottoms[chain.column + index] ?? top) + roomAbove(screen)));
      screens.forEach((screen, index) => {
        at.set(screen.id, { x: columns[chain.column + index]!, y });
        bottoms[chain.column + index] = y + heightOf(screen, options);
      });
    }
    // A flow whose screens are all somewhere else has only its name here.
    end = Math.max(top + 60 / readable, ...bottoms.filter((bottom) => bottom !== undefined));
  });
  const bounds = boundsOf(options, at, model.screens);
  return { scale, at, wide, words, lanes, gaps, columns, bounds: { ...bounds, height: Math.max(bounds.height, (end ?? 0) - bounds.y) } };
}

/** Around these screens, without the words above them. */
export function boundsOf(options: LayoutOptions, at: Layout["at"], screens: readonly MapScreen[]) {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const screen of screens) {
    const { x, y } = at.get(screen.id)!;
    const isFramed = isGrouped(screen);
    left = Math.min(left, x - (isFramed ? frame.left : 0));
    top = Math.min(top, y - (isFramed ? frame.top : 0));
    right = Math.max(right, x + screen.size.width + (isFramed ? frame.right : 0));
    bottom = Math.max(bottom, y + heightOf(screen, options));
  }
  return screens.length === 0 ? { x: 0, y: 0, width: pageWidth, height: 660 } : { x: left, y: top, width: right - left, height: bottom - top };
}

export interface PlacedLink {
  path: string;
  /** Where its name stands: centered beneath a level line, or beside one that goes down. */
  label: Point;
  isBeside: boolean;
  width: number;
}

/** The way of an arrow. Its name keeps its size on the window. */
export function placeLink({ from, to, kind }: MapLink, model: MapModel, { at, gaps, columns, scale }: Layout): PlacedLink {
  const [one, other] = [model.find(from)!, model.find(to)!];
  const [p, q] = [at.get(from)!, at.get(to)!];
  const gap = gaps[columns.indexOf(p.x)] ?? space;
  const right = p.x + one.size.width + (isGrouped(one) ? frame.right : 0);
  // The line of a phone starts beside its own page, and the column goes on for a bit.
  const down = p.x + one.size.width * 0.94;
  const middle = q.y + other.size.height / 2;
  const before = q.x - (isGrouped(other) ? frame.left : 0);
  if (kind === "down") {
    const [y1, y2] = [p.y + footOf(one) + gap * 0.08, q.y - Math.max(gap * 0.08, 36 / scale) - (isGrouped(other) ? frame.top : 0)];
    return { path: `M${down} ${y1}V${y2}`, label: { x: down + 8 / scale, y: (y1 + y2) / 2 }, isBeside: true, width: gap };
  }
  if (kind === "side") {
    const edge = Math.max(right, q.x + other.size.width + (isGrouped(other) ? frame.right : 0));
    const x = edge + gap * 0.22;
    const y = p.y + one.size.height * 0.96;
    return { path: `M${right + gap * 0.06} ${y}H${x}V${middle}H${q.x + other.size.width + (isGrouped(other) ? frame.right : 0) + gap * 0.07}`, label: { x: x + 8 / scale, y: q.y - Math.max(40 / scale, 60) }, isBeside: true, width: gap * 0.7 };
  }
  if (kind === "into") {
    const end = before - gap * 0.12;
    return { path: `M${down} ${p.y + footOf(one) + gap * 0.12}V${middle}H${end}`, label: { x: (p.x + one.size.width + before) / 2, y: middle + 6 / scale }, isBeside: false, width: gap };
  }
  const [start, end] = [right + gap * 0.12, before - gap * 0.12];
  // Pages of another height have another middle.
  const from0 = p.y + Math.min(one.size.height, other.size.height) / 2;
  const level = p.y === q.y ? from0 : middle;
  return { path: `M${start} ${level}H${end}`, label: { x: (start + end) / 2, y: level + 6 / scale }, isBeside: false, width: Math.max(gap, end - start) };
}

export function nearestTo({ x, y }: Point, model: MapModel, { at }: Layout): MapScreen | undefined {
  let best: { screen: MapScreen; distance: number } | undefined;
  for (const screen of model.screens) {
    const place = at.get(screen.id)!;
    const tops = Array.from({ length: Math.max(1, versionsOf(screen).length) }, (_, index) => place.y + versionTop(screen, index));
    const distance = Math.min(...tops.map((top) => Math.hypot(place.x + screen.size.width / 2 - x, top + screen.size.height / 2 - y)));
    if (!best || distance < best.distance) best = { screen, distance };
  }
  return best?.screen;
}
