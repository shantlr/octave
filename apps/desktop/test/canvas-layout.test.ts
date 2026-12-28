import type { DesignRevision } from "@octave/contracts";
import { expect, test } from "vitest";
import { readPress, resolve } from "../src/renderer/ui/resolve.ts";
import { canvasBindings, type CanvasCommand } from "../src/renderer/studio/canvas-command.ts";
import { cardsWithThumbnail, centerOn, firstLook, fitAll, followLayout, layoutOf, maxThumbnails, panBy, resized, reveal, revealChild, zoomAt, type Camera, type CanvasLayout, type Point, type Rect } from "../src/renderer/studio/canvas-layout.ts";

const revision = (directionId: string, number = 1): DesignRevision => ({ id: `${directionId}${number}`, directionId, discussionId: "d", number, parentId: null, title: "", source: { kind: "paste" }, createdAt: "" });
/** "A3 B D2<A1" has a direction A with three revisions, B with one, and D with two that started from A1. */
const tree = (text: string) =>
  text.split(" ").map((part) => {
    const [, id, count, from] = /^([A-Z]+)(\d*)(?:<([A-Z]+\d+))?$/.exec(part)!;
    const revisions = Array.from({ length: Number(count || 1) }, (_, index) => ({ ...revision(id!, index + 1), parentId: index === 0 ? (from ?? null) : `${id}${index}` }));
    return { id: id!, revisions, origin: from === undefined ? undefined : revision(from.replace(/\d+/, ""), Number(/\d+/.exec(from)![0])) };
  });
const layout = (text: string) => layoutOf(tree(text));
const many = (count: number) => layoutOf(Array.from({ length: count }, (_, index) => ({ id: `r${index}`, revisions: [revision(`r${index}`)], origin: undefined })));
const pane = { width: 600, height: 700 };
const camera = (change: Partial<Camera> = {}): Camera => ({ x: 0, y: 0, scale: 1, isFitted: false, isGliding: false, ...change });
const onScreen = ({ x, y, scale }: Camera, point: Point) => ({ x: point.x * scale + x, y: point.y * scale + y });
const onCanvas = ({ x, y, scale }: Camera, point: Point) => ({ x: (point.x - x) / scale, y: (point.y - y) / scale });
const isAllVisible = (at: Camera, card: Rect, room = pane) => {
  const [start, end] = [onScreen(at, card), onScreen(at, { x: card.x + card.width, y: card.y + card.height })];
  return start.x >= 0 && start.y >= 0 && end.x <= room.width && end.y <= room.height;
};
const overlaps = ({ cards }: CanvasLayout) => {
  const all = [...cards.values()];
  return all.some((a, index) => all.slice(index + 1).some((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height));
};

/** The horizontal and vertical parts of a line, without the round corner. */
const partsOf = (path: string) => {
  const branch = /^M(\S+) (\S+)V(\S+)q0 10 10 10H(\S+)$/.exec(path);
  if (!branch) return [];
  const [x, top, bottom, end] = branch.slice(1).map(Number) as [number, number, number, number];
  return [{ x, y: top, width: 0, height: bottom - top }, { x, y: bottom + 10, width: end - x, height: 0 }];
};
const touches = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("every revision has a card, and a branch stands below its exact source", () => {
  const { cards, lines } = layout("A3 B D2<A3 E<A1");
  expect([...cards.keys()]).toEqual(["A1", "A2", "A3", "D1", "D2", "E1", "B1"]);
  const at = (id: string) => cards.get(id)!;
  expect([at("A1").y === at("A3").y, at("A1").x < at("A2").x && at("A2").x < at("A3").x]).toEqual([true, true]);
  for (const [child, source] of [["D1", "A3"], ["E1", "A1"]] as const) expect([at(child).x > at(source).x && at(child).x < at(source).x + at(source).width, at(child).y > at(source).y]).toEqual([true, true]);
  expect(lines.filter(({ isBranch }) => !isBranch).map(({ id }) => id)).toEqual(["A2", "A3", "D2"]);
  expect(lines.filter(({ isBranch }) => isBranch).map(({ id }) => id)).toEqual(["D1", "E1"]);
});

test("a revision made from an older one is not drawn as if it came from the one before it", () => {
  const [direction] = tree("A3");
  direction!.revisions[2]!.parentId = "A1";
  expect(layoutOf([direction!]).lines.map(({ id }) => id)).toEqual(["A2"]);
});

test("a new revision moves nothing, and a new branch never moves its source", () => {
  const before = layout("A2 B C D<A1");
  for (const [id, card] of before.cards) expect(layout("A3 B C D2<A1").cards.get(id)).toEqual(card);
  const after = layout("A2 B C D<A1 E<A2");
  for (const id of ["A1", "A2"]) expect(after.cards.get(id)).toEqual(before.cards.get(id));
  for (const [id, { x }] of before.cards) expect(after.cards.get(id)!.x).toBe(x);
  expect(layout("A2 B C D<A1 E<A2")).toEqual(after);
});

test("nothing overlaps, and no line crosses a card", () => {
  for (const text of ["A3 B<A1 C<A1 D<A3 E2<A2", "A2 B3<A1 C2<B3 D<B1 E4<A2 F<E1 G<E4 H<B1 I J<I1", "A5 B<A5 C<A4 D<A3 E<A2 F<A1 G5<A1 H<G5 I<G1"]) {
    const { cards, lines } = layout(text);
    const all = [...cards.values()];
    expect(overlaps({ cards, lines, size: { width: 0, height: 0 } })).toBe(false);
    for (const { path } of lines) for (const part of partsOf(path)) expect(all.some((card) => touches(part, card))).toBe(false);
    expect(lines.filter(({ isBranch }) => isBranch).every(({ path }) => partsOf(path).length === 2)).toBe(true);
  }
  expect(overlaps(many(40))).toBe(false);
});

test("what is under the pointer stays there during a zoom, up to both limits", () => {
  const start = camera({ x: 37, y: -12, scale: 0.7 });
  const at = { x: 410, y: 93 };
  const point = onCanvas(start, at);
  for (const factor of [1.3, 0.6, 100, 0.0001]) {
    const after = onScreen(zoomAt(start, factor, at, layout("A B C"), pane), point);
    expect([after.x, after.y]).toEqual([expect.closeTo(at.x, 6), expect.closeTo(at.y, 6)]);
  }
  expect(zoomAt(start, 100, at, layout("A"), pane).scale).toBe(2);
  const limit = zoomAt(start, 0.0001, at, layout("A"), pane);
  expect(limit.scale).toBe(0.2);
  // Nothing moves at the limit.
  expect(zoomAt(limit, 0.5, at, layout("A"), pane)).toBe(limit);
  // Below the usual limit after Fit all of a large tree, going out stays put instead of jumping in.
  const far = fitAll(many(400), pane);
  expect(far.scale).toBeLessThan(0.2);
  expect(zoomAt(far, 0.5, at, many(400), pane)).toBe(far);
});

test("Fit all shows everything, never enlarged, and the first look stays readable", () => {
  for (const room of [pane, { width: 280, height: 200 }]) {
    const all = many(40);
    expect(isAllVisible(fitAll(all, room), { x: 0, y: 0, ...all.size }, room)).toBe(true);
  }
  expect(fitAll(layout("A"), pane).scale).toBe(1);
  expect(firstLook(layout("A B"), layout("A B").cards.get("A1")!, pane).isFitted).toBe(true);
  const last = many(40).cards.get("r391")!;
  const first = firstLook(many(40), last, pane);
  expect([first.scale >= 0.5, isAllVisible(first, last)]).toEqual([true, true]);
  // Current keeps a size that someone chose, unless the card would not fit.
  expect([centerOn(camera({ scale: 1.5 }), last, pane).scale, centerOn(camera({ scale: 0.3 }), last, pane).scale]).toEqual([1.5, 0.75]);
  expect(isAllVisible(centerOn(camera({ scale: 2 }), last, { width: 280, height: 300 }), last, { width: 280, height: 300 })).toBe(true);
});

test("the middle stays the middle when the pane changes, and a fitted view stays fitted", () => {
  const after = { width: 380, height: 500 };
  const start = camera({ x: -80, y: 30, scale: 0.9 });
  const middle = onCanvas(start, { x: pane.width / 2, y: pane.height / 2 });
  const next = resized(start, layout("A B C"), pane, after);
  expect(next.scale).toBe(0.9);
  expect(onScreen(next, middle)).toEqual({ x: expect.closeTo(190, 6), y: expect.closeTo(250, 6) });
  expect(resized(fitAll(layout("A B C"), pane), layout("A B C"), pane, after)).toEqual(fitAll(layout("A B C"), after));
});

test("bringing a card into view moves no further than needed", () => {
  const { cards } = layout("A B C D<A1");
  const start = camera();
  expect(reveal(start, { x: 100, y: 100, width: 240, height: 224 }, pane)).toBe(start);
  const below = reveal(start, cards.get("C1")!, pane);
  expect([isAllVisible(below, cards.get("C1")!), below.x, below.scale]).toEqual([true, 24, 1]);
  // Also when the card is larger than the pane at this size.
  const small = { width: 300, height: 260 };
  expect(isAllVisible(reveal(camera({ scale: 2 }), cards.get("D1")!, small), cards.get("D1")!, small)).toBe(true);

  const both = revealChild(camera({ y: 24 }), cards.get("D1")!, cards.get("A1")!, pane);
  expect([isAllVisible(both, cards.get("D1")!), isAllVisible(both, cards.get("A1")!)]).toEqual([true, true]);
  const low = { width: 600, height: 300 };
  expect(isAllVisible(revealChild(camera({ y: 24 }), cards.get("D1")!, cards.get("A1")!, low), cards.get("D1")!, low)).toBe(true);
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
  const [before, after] = [layout("A B C D<A1"), layout("A B C D<A1 E<A1")];
  const start = centerOn(camera(), before.cards.get("B1")!, pane);
  const next = followLayout(start, before, after, pane);
  expect(after.cards.get("B1")!.y).not.toBe(before.cards.get("B1")!.y);
  expect(onScreen(next, after.cards.get("B1")!)).toEqual(onScreen(start, before.cards.get("B1")!));
});

test("the canvas cannot be pushed out of sight, and a zoom past the limit does not jump back", () => {
  const one = layout("A");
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
  expect(cardsWithThumbnail(all, camera(), pane).toSorted()).toEqual(["r01", "r11", "r21"]);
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
