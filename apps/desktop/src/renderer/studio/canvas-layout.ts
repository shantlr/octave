import type { DesignRevision } from "@octave/contracts";
import type { Direction } from "./studio-state.ts";

/** In pixels of the canvas at 100%. The styles keep to the same numbers. */
export const cardSize = { width: 240, height: 240 } as const;
const gap = { x: 36, y: 44 } as const;
/** A branch stands this much to the right of its source, which leaves room for the line on its left. */
const indent = 40;

export const maxScale = 2;
const minScale = 0.2;
/** Below this, nobody can read the names. */
const readableScale = 0.5;
const startScale = 0.75;
/** Around everything in Fit all, and around a card that is brought into view. */
const margin = 24;

export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export type Rect = Point & Size;

/** A point of the canvas is on screen at `point * scale + (x, y)`. */
export interface Camera extends Point {
  scale: number;
  /** Shows everything, and keeps doing so when the pane or the tree changes. */
  isFitted: boolean;
  /** Moves there in a moment instead of at once, so the eye can follow. */
  isGliding: boolean;
}

export interface CanvasLayout {
  /** By the ID of the revision, in the order of reading. */
  cards: ReadonlyMap<string, Rect>;
  /** From a revision to the next one of its direction, or to a direction that started from it. */
  lines: { id: string; path: string; isBranch: boolean }[];
  size: Size;
}

type Placed = Pick<Direction, "id" | "origin"> & { revisions: Pick<DesignRevision, "id" | "parentId">[] };

/**
 * One row for each direction, with all its revisions from left to right. Below it stand the directions that started from one of them,
 * those from the right first, so no line has to cross a card. A new revision or branch never moves the row it comes from.
 */
export function layoutOf(directions: readonly Placed[]): CanvasLayout {
  const children = Map.groupBy(directions, ({ origin }) => origin?.directionId);
  const cards = new Map<string, Rect>();
  const lines: CanvasLayout["lines"] = [];
  /** Gives back where the next row can start. */
  const place = ({ id, revisions, origin }: Placed, x: number, y: number): number => {
    revisions.forEach((revision, index) => {
      const card = { x: x + index * (cardSize.width + gap.x), y, ...cardSize };
      cards.set(revision.id, card);
      // One that was made from an older revision says so on its card instead.
      if (index > 0 && revision.parentId === revisions[index - 1]!.id) lines.push({ id: revision.id, path: `M${card.x - gap.x} ${y + card.height / 2}H${card.x}`, isBranch: false });
    });
    if (origin) {
      const source = cards.get(origin.id)!;
      const down = source.x + indent / 2;
      lines.push({ id: revisions[0]!.id, path: `M${down} ${source.y + source.height}V${y + 40 - 10}q0 10 10 10H${x}`, isBranch: true });
    }
    let next = y + cardSize.height + gap.y;
    const placeOf = (child: Placed) => revisions.findIndex((revision) => revision.id === child.origin!.id);
    for (const child of (children.get(id) ?? []).toSorted((a, b) => placeOf(b) - placeOf(a))) next = place(child, cards.get(child.origin!.id)!.x + indent, next);
    return next;
  };
  let height = 0;
  for (const root of children.get(undefined) ?? []) height = place(root, 0, height);
  return { cards, lines, size: { width: Math.max(0, ...[...cards.values()].map(({ x, width }) => x + width)), height: Math.max(0, height - gap.y) } };
}

const centerOf = ({ x, y, width, height }: Rect): Point => ({ x: x + width / 2, y: y + height / 2 });
const fitScale = (content: Size, pane: Size) => Math.max(0.01, Math.min((pane.width - 2 * margin) / content.width, (pane.height - 2 * margin) / content.height));
const lookAt = (point: Point, scale: number, pane: Size): Camera => ({ x: pane.width / 2 - point.x * scale, y: pane.height / 2 - point.y * scale, scale, isFitted: false, isGliding: false });

export function fitAll({ size }: CanvasLayout, pane: Size): Camera {
  return { ...lookAt(centerOf({ x: 0, y: 0, ...size }), Math.min(1, fitScale(size, pane)), pane), isFitted: true };
}

/** Everything, if its names can be read then. Otherwise the current card and what is around it. */
export function firstLook(layout: CanvasLayout, current: Rect, pane: Size): Camera {
  const all = fitAll(layout, pane);
  return all.scale >= readableScale ? all : lookAt(centerOf(current), Math.min(startScale, fitScale(current, pane)), pane);
}

/** Puts a card in the middle, large enough to read. */
export const centerOn = (camera: Camera, card: Rect, pane: Size) => lookAt(centerOf(card), Math.min(Math.max(camera.scale, startScale), fitScale(card, pane)), pane);

/** What is at `at` on screen stays there. */
export function zoomAt(camera: Camera, factor: number, at: Point, layout: CanvasLayout, pane: Size): Camera {
  // Fit all can go below the usual limit, and then that is the limit.
  const scale = Math.min(maxScale, Math.max(Math.min(minScale, fitScale(layout.size, pane), camera.scale), camera.scale * factor));
  if (scale === camera.scale) return camera;
  const ratio = scale / camera.scale;
  return { x: at.x - (at.x - camera.x) * ratio, y: at.y - (at.y - camera.y) * ratio, scale, isFitted: false, isGliding: false };
}

/** Never so far that nothing is left on screen. */
export function panBy(camera: Camera, dx: number, dy: number, { size }: CanvasLayout, pane: Size): Camera {
  const keep = 2 * margin;
  // A zoom can end past these limits. From there, it only goes back.
  const move = (from: number, by: number, length: number, room: number) => Math.min(Math.max(room - keep, from), Math.max(Math.min(keep - length * camera.scale, from), from + by));
  return { ...camera, x: move(camera.x, dx, size.width, pane.width), y: move(camera.y, dy, size.height, pane.height), isFitted: false, isGliding: false };
}

/** The middle of the pane stays the middle, so what someone looks at does not slip away. */
export function resized(camera: Camera, layout: CanvasLayout, before: Size, after: Size): Camera {
  if (camera.isFitted) return fitAll(layout, after);
  return { ...camera, x: camera.x + (after.width - before.width) / 2, y: camera.y + (after.height - before.height) / 2, isGliding: false };
}

/** Moves only as far as needed, and gets smaller only when there is no other way. Keeps the camera when it is all there. */
export function reveal(camera: Camera, rect: Rect, pane: Size): Camera {
  const most = fitScale(rect, pane);
  // Fit all puts the outer cards exactly on the margin. What rounding adds there is no reason to move.
  const scale = most > camera.scale - 1e-6 ? camera.scale : most;
  const from = scale === camera.scale ? camera : lookAt({ x: (pane.width / 2 - camera.x) / camera.scale, y: (pane.height / 2 - camera.y) / camera.scale }, scale, pane);
  const shift = (start: number, length: number, room: number) => {
    // A pane smaller than its margins has no place that satisfies both sides. The start wins.
    if (start < margin) return margin - start;
    return Math.min(0, Math.max(margin - start, room - margin - (start + length)));
  };
  const dx = shift(rect.x * scale + from.x, rect.width * scale, pane.width);
  const dy = shift(rect.y * scale + from.y, rect.height * scale, pane.height);
  return Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && from === camera ? camera : { x: from.x + dx, y: from.y + dy, scale, isFitted: false, isGliding: true };
}

/** Both when they fit at this size, and otherwise only the new one. */
export function revealChild(camera: Camera, child: Rect, source: Rect | undefined, pane: Size): Camera {
  if (source) {
    const [x, y] = [Math.min(child.x, source.x), Math.min(child.y, source.y)];
    const both = { x, y, width: Math.max(child.x, source.x) + child.width - x, height: Math.max(child.y, source.y) + child.height - y };
    if (fitScale(both, pane) >= camera.scale) return reveal(camera, both, pane);
  }
  return reveal(camera, child, pane);
}

const distanceTo = (card: Rect, camera: Camera, pane: Size) => {
  const { x, y } = centerOf(card);
  return Math.hypot(x * camera.scale + camera.x - pane.width / 2, y * camera.scale + camera.y - pane.height / 2);
};

/** The tree has changed since the camera was set. The card in the middle stays where it is on screen. */
export function followLayout(camera: Camera, before: CanvasLayout, after: CanvasLayout, pane: Size): Camera {
  if (camera.isFitted) return fitAll(after, pane);
  const kept = [...before.cards].filter(([id]) => after.cards.has(id));
  if (kept.length === 0) return camera;
  const [id, from] = kept.reduce((best, next) => (distanceTo(next[1], camera, pane) < distanceTo(best[1], camera, pane) ? next : best));
  const to = after.cards.get(id)!;
  return { ...camera, x: camera.x + (from.x - to.x) * camera.scale, y: camera.y + (from.y - to.y) * camera.scale };
}

/** Each picture is a document of its own, so only the cards on screen have one, and never more than this many. */
export const maxThumbnails = 24;

/** The cards that get a picture, those in the middle first. */
export function cardsWithThumbnail({ cards }: CanvasLayout, camera: Camera, pane: Size) {
  // A little ahead of the edge, so most pictures are there when their card comes in.
  const ahead = 60;
  return [...cards]
    .filter(([, { x, y, width, height }]) => {
      const [left, top] = [x * camera.scale + camera.x, y * camera.scale + camera.y];
      return left < pane.width + ahead && top < pane.height + ahead && left + width * camera.scale > -ahead && top + height * camera.scale > -ahead;
    })
    .map(([id, card]) => ({ id, distance: distanceTo(card, camera, pane) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, maxThumbnails)
    .map(({ id }) => id);
}

/** What a discussion looked at. */
export interface CanvasMemory {
  camera: Camera;
  /** The size of the pane and the tree that the camera was set for. */
  pane: Size;
  layout: CanvasLayout;
}
