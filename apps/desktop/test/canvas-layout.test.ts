import { expect, test } from "vitest";
import { readPress, resolve } from "../src/renderer/ui/resolve.ts";
import { canvasBindings, type CanvasCommand } from "../src/renderer/studio/canvas-command.ts";
import { cardsWithThumbnail, firstLook, fitAll, followLayout, maxThumbnails, panBy, resized, reveal, revealChild, zoomAt, type Camera, type CanvasLayout, type Point, type Rect } from "../src/renderer/studio/canvas-layout.ts";

/** Cards in rows of two, as a canvas could have them. */
const many = (count: number): CanvasLayout => {
  const cards = new Map(Array.from({ length: count }, (_, index) => [`r${index}`, { x: (index % 2) * 395, y: Math.floor(index / 2) * 300, width: 250, height: 250 }] as const));
  return { cards, size: { width: count > 1 ? 645 : 250, height: Math.ceil(count / 2) * 300 - 50 }, arrangement: "", history: "" };
};
const pane = { width: 600, height: 700 };
const camera = (change: Partial<Camera> = {}): Camera => ({ x: 0, y: 0, scale: 1, fit: null, isGliding: false, ...change });
const onScreen = ({ x, y, scale }: Camera, point: Point) => ({ x: point.x * scale + x, y: point.y * scale + y });
const onCanvas = ({ x, y, scale }: Camera, point: Point) => ({ x: (point.x - x) / scale, y: (point.y - y) / scale });
const isAllVisible = (at: Camera, card: Rect, room = pane) => {
  const [start, end] = [onScreen(at, card), onScreen(at, { x: card.x + card.width, y: card.y + card.height })];
  return start.x >= 0 && start.y >= 0 && end.x <= room.width && end.y <= room.height;
};
test("what is under the pointer stays there during a zoom, up to both limits", () => {
  const start = camera({ x: 37, y: -12, scale: 0.7 });
  const at = { x: 410, y: 93 };
  const point = onCanvas(start, at);
  for (const factor of [1.3, 0.6, 100, 0.0001]) {
    const after = onScreen(zoomAt(start, factor, at, many(3), pane), point);
    expect([after.x, after.y]).toEqual([expect.closeTo(at.x, 6), expect.closeTo(at.y, 6)]);
  }
  expect(zoomAt(start, 100, at, many(1), pane).scale).toBe(2);
  const limit = zoomAt(start, 0.0001, at, many(1), pane);
  expect(limit.scale).toBe(0.2);
  // Nothing moves at the limit.
  expect(zoomAt(limit, 0.5, at, many(1), pane)).toBe(limit);
  // Below the usual limit after Fit all of a large tree, going out stays put instead of jumping in.
  const far = fitAll(many(400), pane);
  expect(far.scale).toBeLessThan(0.2);
  expect(zoomAt(far, 0.5, at, many(400), pane)).toBe(far);
});

test("Fit all shows everything, never enlarged, and the first look shows the whole width from the top", () => {
  for (const room of [pane, { width: 280, height: 200 }]) {
    const all = many(40);
    expect(isAllVisible(fitAll(all, room), { x: 0, y: 0, ...all.size }, room)).toBe(true);
  }
  expect(fitAll(many(1), pane).scale).toBe(1);
  const first = firstLook(many(40), pane);
  expect(first).toMatchObject({ x: 16, y: 20, fit: "start" });
  expect(first.scale).toBeCloseTo((pane.width - 32) / 645, 6);
  // A long flow starts at its first screen, in a size that can be read.
  expect(firstLook({ ...many(20), size: { width: 9000, height: 336 } }, pane)).toMatchObject({ x: 16, y: 20, scale: 0.65 });
  expect(firstLook(many(1), pane)).toMatchObject({ x: 175, y: 225, scale: 1 });
});

test("the middle stays the middle when the pane changes, and a fitted view stays fitted", () => {
  const after = { width: 380, height: 500 };
  const start = camera({ x: -80, y: 30, scale: 0.9 });
  const middle = onCanvas(start, { x: pane.width / 2, y: pane.height / 2 });
  const next = resized(start, many(3), pane, after);
  expect(next.scale).toBe(0.9);
  expect(onScreen(next, middle)).toEqual({ x: expect.closeTo(190, 6), y: expect.closeTo(250, 6) });
  expect(resized(fitAll(many(3), pane), many(3), pane, after)).toEqual(fitAll(many(3), after));
});

test("bringing a card into view moves no further than needed", () => {
  const { cards } = many(6);
  const start = camera();
  expect(reveal(start, { x: 100, y: 100, width: 240, height: 224 }, pane)).toBe(start);
  const below = reveal(start, cards.get("r4")!, pane);
  expect([isAllVisible(below, cards.get("r4")!), below.x, below.scale]).toEqual([true, 24, 1]);
  // Also when the card is larger than the pane at this size.
  const small = { width: 300, height: 260 };
  expect(isAllVisible(reveal(camera({ scale: 2 }), cards.get("r2")!, small), cards.get("r2")!, small)).toBe(true);

  const both = revealChild(camera({ y: 24 }), cards.get("r2")!, cards.get("r0")!, pane);
  expect([isAllVisible(both, cards.get("r2")!), isAllVisible(both, cards.get("r0")!)]).toEqual([true, true]);
  const low = { width: 600, height: 300 };
  expect(isAllVisible(revealChild(camera({ y: 24 }), cards.get("r2")!, cards.get("r0")!, low), cards.get("r2")!, low)).toBe(true);
});

test("a fitted view stays fitted when a card that is all there gets the focus", () => {
  // Fit all puts the outer cards exactly on the margin, so rounding must not count as a move.
  for (let count = 1; count <= 8; count += 1) {
    for (let width = 280; width < 1000; width += 37) {
      const [all, room] = [many(count), { width, height: 400 }];
      const fitted = fitAll(all, room);
      for (const card of all.cards.values()) expect(reveal(fitted, card, room)).toBe(fitted);
    }
  }
});

test("the card in the middle stays put when others appear before it", () => {
  const before = many(6);
  const after = { ...before, cards: new Map([...before.cards].map(([id, card]) => [id, { ...card, y: card.y + 137 }] as const)) };
  const start = camera({ x: 5, y: -290 });
  const next = followLayout(start, before, after, pane);
  expect(onScreen(next, after.cards.get("r2")!)).toEqual(onScreen(start, before.cards.get("r2")!));
});

test("the canvas cannot be pushed out of sight, and a zoom past the limit does not jump back", () => {
  const one = many(1);
  for (const [dx, dy] of [[9999, 0], [-9999, -9999]] as const) {
    const at = panBy(camera(), dx, dy, one, pane);
    const [start, end] = [onScreen(at, { x: 0, y: 0 }), onScreen(at, { x: one.size.width, y: one.size.height })];
    expect([start.x < pane.width, start.y < pane.height, end.x > 0, end.y > 0]).toEqual([true, true, true, true]);
  }
  const outside = camera({ x: 900 });
  expect([panBy(outside, 10, 0, one, pane).x, panBy(outside, -10, 0, one, pane).x]).toEqual([900, 890]);
});

test("only cards on screen have a picture, and never more than the limit", () => {
  const all = many(100);
  expect(cardsWithThumbnail(all, camera(), pane).toSorted()).toEqual(["r0", "r1", "r2", "r3", "r4", "r5"]);
  expect(cardsWithThumbnail(all, fitAll(all, pane), pane)).toHaveLength(maxThumbnails);
});

test("keys with a modifier, a held V and text that is being composed are left alone", () => {
  const key = (key: string, change = {}) => {
    const press = readPress({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, repeat: false, ...change }, true);
    if (!press) return;
    let command: CanvasCommand | undefined;
    const result = resolve([{ name: "canvas", bindings: canvasBindings(value => { command = value; }) }], { ...press, editing: false });
    if (result.reason === "matched") result.binding.run();
    return command;
  };
  expect(["v", "V", "0", "+", "=", "-", "x"].map((name) => key(name))).toEqual(["toggle", "toggle", "fit", "in", "in", "out", undefined]);
  expect([key("+", { shiftKey: true }), key("+", { repeat: true })]).toEqual(["in", "in"]);
  for (const change of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }, { defaultPrevented: true }, { repeat: true }, { shiftKey: true }]) expect(key("v", change)).toBeUndefined();
});
