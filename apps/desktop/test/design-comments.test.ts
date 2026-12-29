import { expect, test } from "vitest";
import { besideBox, pinPlaces } from "../src/renderer/studio/comment-layout.ts";
import { drawingLoop } from "../src/renderer/studio/drawing-loop.ts";
import { readReply } from "../src/renderer/studio/inspector-reply.ts";

const area = { width: 600, height: 400 };

test("pins stay inside the preview and never cover each other", () => {
  const box = { x: 100, y: 50, width: 80, height: 20 };
  const [first, second, hidden, edge] = pinPlaces([box, box, undefined, { x: 0, y: -10, width: 900, height: 900 }], { x: 0, y: 0, ...area });
  expect(first).toEqual({ x: 180, y: 50 });
  expect(second).toEqual({ x: 155, y: 50 });
  expect(hidden).toBeUndefined();
  expect(edge).toEqual({ x: 586.5, y: 13.5 });
});

test("pins stay on the screen of a phone, not in the room around it", () => {
  const tall = { x: 200, y: -300, width: 200, height: 2000 };
  expect(pinPlaces([tall], { x: 200, y: 40, width: 180, height: 300 })).toEqual([{ x: 366.5, y: 53.5 }]);
});

test.each([
  ["to the right", { x: 20, y: 100, width: 100, height: 40 }, { x: 136, y: 92 }],
  ["to the left", { x: 450, y: 100, width: 100, height: 40 }, { x: 122, y: 92 }],
  ["below", { x: 150, y: 20, width: 300, height: 40 }, { x: 138, y: 76 }],
  ["above", { x: 150, y: 340, width: 300, height: 40 }, { x: 138, y: 134 }],
  ["inside of an element that fills everything", { x: 0, y: 0, width: 600, height: 400 }, { x: 280, y: 8 }],
  ["at the bottom without an element", undefined, { x: 144, y: 202 }],
])("a note stands %s", (_name, box, place) => {
  expect(besideBox(box, { width: 312, height: 190 }, area)).toEqual(place);
});

test("a page cannot send the Studio anything that does not look right", () => {
  const say = (message: unknown) => readReply({ octaveStudio: message });
  const box = { x: 1, y: 2, width: 3, height: 4 };
  expect(say({ type: "selected", trail: ["Page"], box })).toEqual({ type: "selected", trail: ["Page"], box });
  expect(say({ type: "selected", trail: ["Page"], box: { ...box, x: Infinity } })).toEqual({ type: "selected", trail: null, box: null });
  expect(say({ type: "selected", trail: ["x".repeat(500)], box })).toEqual({ type: "selected", trail: null, box: null });
  expect(say({ type: "circled", requestId: "stroke", parts: [{ selector: "body" }] })).toBeUndefined();
  expect(say({ type: "picked", target: null })).toBeUndefined();
  expect(say({ type: "picked", requestId: "click", target: { trail: ["Page"] } })).toEqual({ type: "picked", requestId: "click", target: null });
  expect(say({ type: "places", places: { a: box, b: "lost", c: "elsewhere", d: null } })).toEqual({ type: "places", places: { a: box, b: "lost" } });
  for (const other of [null, 1, "ready", { type: "send" }]) expect(say(other)).toBeUndefined();
  expect(readReply(null)).toBeUndefined();
});

test("a nearly closed loop follows the stroke, excluding corners outside the line", () => {
  const loop = drawingLoop([[0, 20], [20, 0], [40, 20], [20, 40], [2, 22]]);
  expect(loop?.inside(20, 20)).toBe(true);
  expect(loop?.inside(3, 3)).toBe(false);
  expect(drawingLoop([[0, 20], [20, 0], [40, 20], [20, 40]])).toBeUndefined();
  expect(drawingLoop([[0, 20], [20, 21], [40, 20], [0, 22]])).toBeUndefined();
});
