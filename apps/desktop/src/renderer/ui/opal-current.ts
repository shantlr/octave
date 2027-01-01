/** Lavender, blue and pink. */
const ribbons = ["127,90,246", "77,184,246", "241,142,207"];
/** How a soft spot fades from its center to its edge. */
const falloff = [[0, 1], [0.25, 0.84], [0.5, 0.44], [0.75, 0.12], [1, 0]] as const;
/** Of the height of the field. */
const ribbonWidth = 0.6;
const spots = 36;
/** Milliseconds. The pattern repeats after two of them. */
const period = 3600;

function paint(context: CanvasRenderingContext2D, width: number, height: number, turn: number) {
  context.clearRect(0, 0, width, height);
  for (const [index, color] of ribbons.entries()) {
    const shift = turn / 2 + index * 2.094;
    for (let spot = 0; spot <= spots; spot += 1) {
      const along = spot / spots;
      const y = height * (0.5 + 0.32 * Math.sin(4 * along - shift) + 0.18 * Math.cos(7 * along + turn / 2 + index));
      const alpha = 0.033 + 0.058 * (0.5 + 0.5 * Math.cos(2 * Math.PI * along - shift));
      context.save();
      context.translate(width * along, y);
      context.scale(width * 0.155, height * ribbonWidth * 1.52);
      const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
      for (const [stop, strength] of falloff) gradient.addColorStop(stop, `rgba(${color},${alpha * strength})`);
      context.fillStyle = gradient;
      context.fillRect(-1, -1, 2, 2);
      context.restore();
    }
  }
}

/** Paints the ribbons at the size that the canvas has on screen, and only while it has one. Returns what ends it. */
export function animateCurrent(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d")!;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const events = new AbortController();
  let frame = 0;
  let started: number | undefined;

  const draw = (now: number) => {
    cancelAnimationFrame(frame);
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) {
      started = undefined;
      return;
    }
    // The soft gradients scale with the field. Bound the work even on a full Retina window.
    const scale = Math.min(devicePixelRatio, 2);
    const columns = Math.min(480, Math.round(width * scale));
    const rows = Math.min(320, Math.round(height * scale));
    if (canvas.width !== columns) canvas.width = columns;
    if (canvas.height !== rows) canvas.height = rows;
    context.setTransform(columns / width, 0, 0, rows / height, 0, 0);
    started ??= now;
    paint(context, width, height, still.matches ? 0 : (2 * Math.PI * Math.max(0, now - started)) / period);
    if (!still.matches) frame = requestAnimationFrame(draw);
  };
  const redraw = () => draw(performance.now());

  // Also reports when the canvas appears and when it is gone.
  const size = new ResizeObserver(redraw);
  size.observe(canvas);
  still.addEventListener("change", redraw, { signal: events.signal });
  return () => {
    cancelAnimationFrame(frame);
    size.disconnect();
    events.abort();
  };
}
