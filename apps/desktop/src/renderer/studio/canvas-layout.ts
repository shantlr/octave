export const maxScale = 2;
const minScale = 0.2;
/** Below this, nobody can read the names. */
const readableScale = 0.65;
/** Around everything in Fit all, and around a card that is brought into view. */
const margin = 24;
/** Around the first look. */
const side = 16;
const top = 20;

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
  /** `all` shows everything, and `start` is how a canvas opens. Both keep doing so when the pane or the designs change. `null` once someone has moved it. */
  fit: "all" | "start" | null;
  /** Moves there in a moment instead of at once, so the eye can follow. */
  isGliding: boolean;
}

export interface CanvasLayout {
  /** By place, in the order of reading. */
  cards: ReadonlyMap<string, Rect>;
  size: Size;
  /** Changes when everything gets another place, so the canvas starts anew. */
  arrangement: string;
  /** Changes when someone opens or closes a history. What is above it keeps its place. */
  history: string;
}

const centerOf = ({ x, y, width, height }: Rect): Point => ({ x: x + width / 2, y: y + height / 2 });
const fitScale = (content: Size, pane: Size) => Math.max(0.01, Math.min((pane.width - 2 * margin) / content.width, (pane.height - 2 * margin) / content.height));
const lookAt = (point: Point, scale: number, pane: Size): Camera => ({ x: pane.width / 2 - point.x * scale, y: pane.height / 2 - point.y * scale, scale, fit: null, isGliding: false });

export function fitAll({ cards, size }: CanvasLayout, pane: Size): Camera {
  const camera = lookAt(centerOf({ x: 0, y: 0, ...size }), Math.min(1, fitScale(size, pane)), pane);
  return { ...camera, y: cards.size > 1 ? margin : camera.y, fit: "all" };
}

/** The whole width from the top, in a size that can be read. */
export function firstLook({ cards, size }: CanvasLayout, pane: Size): Camera {
  const scale = Math.max(readableScale, Math.min(1, (pane.width - 2 * side) / size.width));
  return {
    x: Math.max(side, (pane.width - size.width * scale) / 2),
    y: cards.size > 1 ? top : Math.max(top, (pane.height - size.height * scale) / 2),
    scale,
    fit: "start",
    isGliding: false,
  };
}

/** What is at `at` on screen stays there. */
export function zoomAt(camera: Camera, factor: number, at: Point, layout: CanvasLayout, pane: Size): Camera {
  // Fit all can go below the usual limit, and then that is the limit.
  const scale = Math.min(maxScale, Math.max(Math.min(minScale, fitScale(layout.size, pane), camera.scale), camera.scale * factor));
  if (scale === camera.scale) return camera;
  const ratio = scale / camera.scale;
  return { x: at.x - (at.x - camera.x) * ratio, y: at.y - (at.y - camera.y) * ratio, scale, fit: null, isGliding: false };
}

/** Never so far that nothing is left on screen. */
export function panBy(camera: Camera, dx: number, dy: number, { size }: CanvasLayout, pane: Size): Camera {
  const keep = 2 * margin;
  // A zoom can end past these limits. From there, it only goes back.
  const move = (from: number, by: number, length: number, room: number) => Math.min(Math.max(room - keep, from), Math.max(Math.min(keep - length * camera.scale, from), from + by));
  return { ...camera, x: move(camera.x, dx, size.width, pane.width), y: move(camera.y, dy, size.height, pane.height), fit: null, isGliding: false };
}

const refit = ({ fit }: Camera, layout: CanvasLayout, pane: Size) => (fit === "all" ? fitAll(layout, pane) : firstLook(layout, pane));

/** The middle of the pane stays the middle, so what someone looks at does not slip away. */
export function resized(camera: Camera, layout: CanvasLayout, before: Size, after: Size): Camera {
  if (camera.fit) return refit(camera, layout, after);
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
  return Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && from === camera ? camera : { x: from.x + dx, y: from.y + dy, scale, fit: null, isGliding: true };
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

/** The designs have changed since the camera was set. The card in the middle stays where it is on screen. */
export function followLayout(camera: Camera, before: CanvasLayout, after: CanvasLayout, pane: Size): Camera {
  if (camera.fit) return refit(camera, after, pane);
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
  /** The size of the pane and the layout that the camera was set for. */
  pane: Size;
  layout: CanvasLayout;
}

/** Where to look now, after whatever changed since. */
export function nextCamera(before: CanvasMemory | undefined, layout: CanvasLayout, pane: Size): Camera {
  if (!before || before.layout.arrangement !== layout.arrangement) return firstLook(layout, pane);
  // An open history pushes away only what is below it. Nothing else may move under the pointer.
  const camera = before.layout.history === layout.history ? followLayout(before.camera, before.layout, layout, before.pane) : { ...before.camera, fit: null };
  return resized(camera, layout, before.pane, pane);
}
