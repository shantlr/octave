import { expect, test } from "vitest";
import { fit, maxScale, panBy, wheelFactor, zoomTo, type Zoom } from "../src/renderer/image-zoom.ts";

const area = { width: 1000, height: 600 };
/** Fits with 600 by 600, so there is room on its left and right. */
const picture = { width: 1200, height: 1200 };
const wheel = (change: Partial<Parameters<typeof wheelFactor>[0]>) => wheelFactor({ deltaY: 0, deltaMode: 0, ctrlKey: false, ...change });

test("what is under the pointer stays there", () => {
  const at = { x: 120, y: -80 };
  const pointOf = ({ scale, x, y }: Zoom) => ({ x: (at.x - x) / scale, y: (at.y - y) / scale });
  const near = zoomTo(fit, 4, at, picture, area);
  expect(near.scale).toBe(4);
  expect(pointOf(near).x).toBeCloseTo(at.x);
  expect(pointOf(near).y).toBeCloseTo(at.y);
  const nearer = zoomTo(near, 6, at, picture, area);
  expect(pointOf(nearer).x).toBeCloseTo(at.x);
  expect(pointOf(nearer).y).toBeCloseTo(at.y);
});

test("the scale stays between fit and the maximum, and fit is always in the middle", () => {
  const near = zoomTo(fit, 100, { x: 200, y: 100 }, picture, area);
  expect(near.scale).toBe(maxScale);
  expect(zoomTo(near, 0.2, { x: -300, y: 250 }, picture, area)).toEqual(fit);
  expect(panBy(fit, 50, 50, picture, area)).toEqual(fit);
});

test("a drag ends at the edges and turns back at once", () => {
  const near = zoomTo(fit, 2, { x: 0, y: 0 }, picture, area);
  const edge = panBy(near, 5000, -5000, picture, area);
  // 1200 by 1200 now.
  expect(edge).toEqual({ scale: 2, x: 100, y: -300 });
  expect(panBy(edge, -10, 10, picture, area)).toEqual({ scale: 2, x: 90, y: -290 });
});

test("a side that still fits stays in the middle, and a smaller area brings the picture back", () => {
  const near = zoomTo(fit, 1.5, { x: 200, y: 200 }, picture, area);
  expect(near.x).toBeCloseTo(0);
  expect(near.y).toBeCloseTo(-100);
  const edge = panBy(zoomTo(fit, 2, { x: 0, y: 0 }, picture, area), 0, 300, picture, area);
  expect(panBy(edge, 0, 0, picture, { width: 1000, height: 300 }).y).toBe(150);
});

test("wheels and pinches enlarge upwards, by a limited step", () => {
  expect(wheel({ deltaY: -100 })).toBeCloseTo(Math.exp(0.2));
  expect(wheel({ deltaY: 100 })).toBeCloseTo(Math.exp(-0.2));
  expect(wheel({ deltaY: -10, ctrlKey: true })).toBeCloseTo(Math.exp(0.12));
  expect(wheel({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(Math.exp(0.192));
  expect(wheel({ deltaY: -9000 })).toBeCloseTo(Math.exp(0.35));
  expect(wheel({})).toBe(1);
});
