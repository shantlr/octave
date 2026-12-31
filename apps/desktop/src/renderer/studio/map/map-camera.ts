import { beforeGap, boundsOf, footOf, frame, isGrouped, layoutMap, nearestTo, scales, thumbsOf, versionTop, type Camera, type Layout, type LayoutOptions, type Point, type Size } from "./map-layout.ts";
import { versionsOf, type MapModel, type MapScreen } from "./map-model.ts";

/** Whether the camera shows everything, or the start of a long flow, until someone moves it. */
export type Fitted = "all" | "start" | false;

/** Kept while another pane or discussion is open. */
export interface CameraMemory {
  camera: Camera;
  fitted: Fitted;
  pane: Size;
}

/** What a review wants to see around one screen. */
export interface Aim {
  screenId: string;
  /** One of its versions, or all of them. */
  version: number | "all";
  /** The earlier page lies above it. */
  hasBefore: boolean;
}

/** Everything on the map stays readable this far out. */
const readable = 0.22;
const travel = 600;
/** The zoom buttons lie beneath the screen of a stop. */
const zoomRoom = 44;

interface CameraOptions {
  /** Draws the map as this camera sees it. */
  paint: (camera: Camera, layout: Layout) => void;
  isStill: () => boolean;
}

/**
 * Where someone looks at the map. It moves many times a second, so nothing of it passes through React.
 * The space between screens follows the scale, so each movement keeps one screen in its place and lets the others follow.
 */
export class MapCamera {
  readonly #options: CameraOptions;
  #model: MapModel | undefined;
  #layoutOptions: LayoutOptions = {};
  #pane: Size = { width: 0, height: 0 };
  #flow: string | undefined;
  #aim: Aim | undefined;
  /** Where the view goes, and what can be seen on the way there. */
  #camera: Camera = { x: 0, y: 0, scale: 0.5 };
  #shown: Camera = this.#camera;
  #layout: Layout | undefined;
  #frame = 0;
  fitted: Fitted = false;

  constructor(options: CameraOptions) {
    this.#options = options;
  }

  /** Nothing has a place before the first update. */
  get isReady() {
    return this.#model !== undefined;
  }
  get shown() {
    return this.#shown;
  }
  get target() {
    return this.#camera;
  }
  get pane() {
    return this.#pane;
  }
  get memory(): CameraMemory {
    return { camera: this.#camera, fitted: this.fitted, pane: this.#pane };
  }

  layoutAt(scale: number): Layout {
    if (this.#layout?.scale !== scale) this.#layout = layoutMap(this.#model!, this.#layoutOptions, scale);
    return this.#layout;
  }

  /** Takes over what is on the map now. What someone looks at stays where it is. */
  update(model: MapModel, options: LayoutOptions, pane: Size, memory: CameraMemory | undefined) {
    const [before, layoutBefore] = [this.#model, this.#model && this.layoutAt(this.#shown.scale)];
    const isResized = pane.width !== this.#pane.width || pane.height !== this.#pane.height;
    const lastPane = this.#pane;
    this.#model = model;
    this.#layoutOptions = options;
    this.#layout = undefined;
    this.#pane = pane;
    if (!before || !layoutBefore) {
      if (!memory) return this.start(false);
      this.#camera = memory.camera;
      this.fitted = memory.fitted;
      if (pane.width !== memory.pane.width || pane.height !== memory.pane.height) return this.#resize(memory.pane);
      return this.#go(false);
    }
    const middle = this.#toMap({ x: lastPane.width / 2, y: lastPane.height / 2 }, this.#shown);
    const lead = nearestTo(middle, before, layoutBefore);
    const place = lead && model.find(lead.id) && this.layoutAt(this.#shown.scale).at.get(lead.id);
    if (lead && place) {
      const was = layoutBefore.at.get(lead.id)!;
      const [dx, dy] = [(was.x - place.x) * this.#shown.scale, (was.y - place.y) * this.#shown.scale];
      this.#camera = { ...this.#camera, x: this.#camera.x + dx, y: this.#camera.y + dy };
      this.#shown = { ...this.#shown, x: this.#shown.x + dx, y: this.#shown.y + dy };
    }
    if (isResized) return this.#resize(lastPane);
    if (this.#frame === 0) this.#shown = this.#camera;
    this.#draw();
  }

  #resize(from: Size) {
    if (this.#aim) return this.aim(this.#aim, false);
    if (this.fitted === "start") return this.start(false);
    if (this.fitted) return this.fit(this.#flow, false);
    this.#camera = { ...this.#camera, x: this.#camera.x + (this.#pane.width - from.width) / 2, y: this.#camera.y + (this.#pane.height - from.height) / 2 };
    this.#go(false);
  }

  #toMap({ x, y }: Point, { x: left, y: top, scale }: Camera): Point {
    return { x: (x - left) / scale, y: (y - top) / scale };
  }
  toMap(point: Point) {
    return this.#toMap(point, this.#shown);
  }
  nearest(point: Point) {
    return nearestTo(this.toMap(point), this.#model!, this.layoutAt(this.#shown.scale));
  }

  #draw() {
    this.#options.paint(this.#shown, this.layoutAt(this.#shown.scale));
  }

  #place(screen: MapScreen, scale: number, version = 0): Point {
    const { x, y } = this.layoutAt(scale).at.get(screen.id)!;
    return { x: x + screen.size.width / 2, y: y + versionTop(screen, version) + screen.size.height / 2 };
  }

  /** The screen that ends up in the middle leads, while the space around it changes. */
  #go(isGliding: boolean) {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    const to = this.#camera;
    const { width, height } = this.#pane;
    const lead = isGliding && !this.#options.isStill() && width > 0 ? nearestTo(this.#toMap({ x: width / 2, y: height / 2 }, to), this.#model!, this.layoutAt(to.scale)) : undefined;
    if (!lead) {
      this.#shown = to;
      return this.#draw();
    }
    const from = this.#shown;
    const seen = (camera: Camera) => {
      const { x, y } = this.#place(lead, camera.scale);
      return { x: x * camera.scale + camera.x, y: y * camera.scale + camera.y };
    };
    const [a, b] = [seen(from), seen(to)];
    const began = performance.now();
    const step = (now: number) => {
      const time = Math.max(0, (now - began) / travel);
      if (time >= 1) {
        this.#frame = 0;
        this.#shown = this.#camera;
        return this.#draw();
      }
      const eased = time < 0.5 ? 4 * time ** 3 : 1 - (2 - 2 * time) ** 3 / 2;
      const scale = from.scale * (to.scale / from.scale) ** eased;
      const place = this.#place(lead, scale);
      this.#shown = { scale, x: a.x + (b.x - a.x) * eased - place.x * scale, y: a.y + (b.y - a.y) * eased - place.y * scale };
      this.#draw();
      this.#frame = requestAnimationFrame(step);
    };
    this.#frame = requestAnimationFrame(step);
  }

  stop() {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  /** From here on, the person decides where to look. */
  #free() {
    this.fitted = false;
    this.#aim = undefined;
    if (this.#frame === 0) return;
    this.stop();
    this.#camera = this.#shown;
  }

  #clamp() {
    const { x, y, width, height } = this.layoutAt(this.#camera.scale).bounds;
    const { scale } = this.#camera;
    const within = (value: number, from: number, size: number, room: number) => Math.min(room - 50 - from * scale, Math.max(50 - (from + size) * scale, value));
    this.#camera = { scale, x: within(this.#camera.x, x, width, this.#pane.width), y: within(this.#camera.y, y, height, this.#pane.height) };
  }

  pan(dx: number, dy: number) {
    this.#free();
    this.#camera = { ...this.#camera, x: this.#camera.x + dx, y: this.#camera.y + dy };
    this.#clamp();
    this.#go(false);
  }

  /** What lies under the pointer stays there, also when the space changes. */
  zoom(factor: number, at: Point = { x: this.#pane.width / 2, y: this.#pane.height / 2 }) {
    this.#free();
    const now = this.#camera;
    const scale = Math.max(Math.min(scales.least, now.scale), Math.min(scales.most, now.scale * factor));
    const point = this.#toMap(at, now);
    const lead = nearestTo(point, this.#model!, this.layoutAt(now.scale));
    const was = lead ? this.layoutAt(now.scale).at.get(lead.id)! : { x: 0, y: 0 };
    const is = lead ? this.layoutAt(scale).at.get(lead.id)! : was;
    this.#camera = { scale, x: at.x - (point.x - was.x + is.x) * scale, y: at.y - (point.y - was.y + is.y) * scale };
    this.#clamp();
    this.#go(false);
  }

  /** How far to go depends on the space, and the space on how far. A few rounds settle it. */
  #fitting(flow: string | undefined) {
    const screens = flow === undefined ? this.#model!.screens : this.#model!.screens.filter(({ id }) => this.#model!.flowsOf.get(id)?.includes(flow));
    const boundsAt = (scale: number) => {
      const layout = this.layoutAt(scale);
      const all = boundsOf(this.#layoutOptions, layout.at, screens);
      return flow === undefined ? { ...all, height: Math.max(all.height, layout.bounds.height) } : all;
    };
    let scale = 0.33;
    let above = 0;
    for (let round = 0; round < 30; round += 1) {
      const { width, height } = boundsAt(scale);
      above = this.#wordsAbove(screens, scale);
      scale = Math.max(scales.least, Math.min(0.33, (this.#pane.width - 60) / width, (this.#pane.height - 50 - above) / height));
    }
    return { scale, above, bounds: boundsAt(scale) };
  }

  /** What the words of the uppermost screens need. More than half of the window would leave no room for the screens. */
  #wordsAbove(screens: readonly MapScreen[], scale: number) {
    const { at, words } = this.layoutAt(scale);
    const top = Math.min(...screens.map(({ id }) => at.get(id)!.y));
    return Math.min(this.#pane.height / 2, Math.max(120, ...screens.filter(({ id }) => at.get(id)!.y === top).map(({ id }) => words.get(id)! + 10)));
  }

  #center({ x, y }: Point, scale: number, isGliding: boolean) {
    this.#camera = { scale, x: this.#pane.width / 2 - x * scale, y: this.#pane.height / 2 - y * scale };
    this.#go(isGliding);
  }

  fit(flow: string | undefined, isGliding = true) {
    this.#aim = undefined;
    this.fitted = "all";
    this.#flow = flow;
    const { scale, bounds, above } = this.#fitting(flow);
    this.#center({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 - above / 2 / scale }, scale, isGliding);
  }

  /** The first look keeps the words readable. When not everything fits that way, it starts where the flow does. */
  start(isGliding = true) {
    const { scale } = this.#fitting(undefined);
    this.fit(undefined, isGliding && scale >= readable);
    if (scale >= readable) return;
    this.fitted = "start";
    const first = this.#model!.screens[0];
    const isFramed = first !== undefined && isGrouped(first);
    this.#camera = { scale: 0.24, x: 28, y: Math.max(165, first ? this.#wordsAbove(this.#model!.screens, 0.24) + 25 : 0) + (isFramed ? frame.top * 0.24 : 0) };
    this.#go(isGliding);
  }

  /** One screen at its own size, or as large as fits. The name above it keeps its room. */
  show(screenId: string, version = 0, most = 1) {
    const screen = this.#model!.find(screenId);
    if (!screen) return;
    this.#free();
    const { width, height } = this.#pane;
    const scaleBelow = (above: number) => Math.max(0.05, Math.min(most, (width - 30) / screen.size.width, (height - 40 - above) / screen.size.height));
    const aboveAt = (scale: number) => (version > 0 ? 130 : Math.min(height / 2, Math.max(130, this.layoutAt(scale).words.get(screenId)!)));
    const scale = scaleBelow(aboveAt(scaleBelow(130)));
    const { x, y } = this.#place(screen, scale, version);
    this.#center({ x, y: y - aboveAt(scale) / 2 / scale }, scale, true);
  }

  /** The screen of a stop, and whatever it is compared with. */
  aim(aim: Aim, isGliding = true) {
    const screen = this.#model!.find(aim.screenId);
    if (!screen) return;
    this.#free();
    this.#aim = aim;
    const { width, height } = this.#pane;
    const isFramed = isGrouped(screen);
    const above = aim.hasBefore ? screen.size.height + beforeGap + (isFramed ? 100 : 0) : isFramed ? frame.top : 0;
    const count = versionsOf(screen).length;
    const below = aim.version === "all" ? versionTop(screen, count - 1) : 0;
    const side = isFramed ? frame.left : 0;
    const usual = isFramed ? 115 : 85;
    // The name of its flow stands above some of them, and the words of a phone stand above its button.
    const room = usual + (this.#model!.titles.has(screen.id) ? 20 : 0) + (this.layoutAt(this.#camera.scale).wide.has(screen.id) ? 31 : 0);
    const scale = Math.max(0.05, Math.min(1.1, (width - 40) / (screen.size.width + side), (height - room - zoomRoom) / (screen.size.height + above + below)));
    const { x, y } = this.#place(screen, scale, aim.version === "all" ? 0 : aim.version);
    this.#center({ x: x - side / 2, y: y + (below - above) / 2 + (zoomRoom / 2 - 20 - (room - usual) / 2) / scale }, scale, isGliding);
  }

  /** Brings a point of the map into view without changing much. */
  reveal(screenId: string, dx: number, dy: number, least: number, most = Infinity) {
    const screen = this.#model!.find(screenId);
    if (!screen) return;
    this.#free();
    const scale = Math.min(most, Math.max(least, this.#camera.scale));
    const { x, y } = this.layoutAt(scale).at.get(screenId)!;
    this.#center({ x: x + dx, y: y + dy }, scale, true);
  }

  /** Leads to what was set aside beneath a screen, unless that is in sight. */
  showFoot(screenId: string) {
    const screen = this.#model!.find(screenId);
    if (!screen) return;
    const least = Math.min(this.#camera.scale, (this.#pane.height - 170) / (footOf(screen) + thumbsOf(screen, false).height));
    const { y } = this.layoutAt(least).at.get(screenId)!;
    const foot = footOf(screen) + thumbsOf(screen, false).height;
    const { height } = this.#pane;
    const isSeen = least === this.#camera.scale && this.isVisible(screenId) && (y + foot) * least + this.#camera.y < height - 20;
    if (!isSeen) this.reveal(screenId, screen.size.width / 2, foot / 2 - 40 / least, least, least);
  }

  isVisible(screenId: string) {
    const place = this.layoutAt(this.#camera.scale).at.get(screenId);
    const screen = this.#model!.find(screenId);
    if (!place || !screen) return false;
    const { x, y, scale } = this.#camera;
    const middle = { x: (place.x + screen.size.width / 2) * scale + x, y: (place.y + screen.size.height / 2) * scale + y };
    return middle.x >= 0 && middle.x <= this.#pane.width && middle.y >= 0 && middle.y <= this.#pane.height;
  }
}
