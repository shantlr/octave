import type { Drawing } from "@octave/contracts";

/** Close small gaps in a hand-drawn loop, but leave underlines and open arcs alone. */
export function drawingLoop(points: Drawing["points"]) {
  if (points.length < 4) return;
  const [x0, y0] = points[0]!;
  const [endX, endY] = points.at(-1)!;
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
  if (Math.min(width, height) < 6 || Math.hypot(endX - x0, endY - y0) > Math.hypot(width, height) * 0.3) return;
  // Even-odd fill follows the actual outline, including concave edges.
  function inside(x: number, y: number) {
    let hit = false;
    let [a, b] = points.at(-1)!;
    for (const [u, v] of points) {
      if ((b > y) !== (v > y) && x < a + (u - a) * (y - b) / (v - b)) hit = !hit;
      a = u;
      b = v;
    }
    return hit;
  }
  return { left, top, width, height, inside };
}
