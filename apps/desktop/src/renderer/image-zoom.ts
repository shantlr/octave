export interface Size {
  width: number;
  height: number;
}

/** The picture is `scale` times as large as it fits, and its middle is `x` and `y` away from the middle of the area. */
export interface Zoom {
  scale: number;
  x: number;
  y: number;
}

export const fit: Zoom = { scale: 1, x: 0, y: 0 };
export const maxScale = 12;
/** What a double click on a picture that fits enlarges it to. */
export const closeUp = 3;

/** Until its edges meet those of the area. A side that fits stays in the middle. */
function within({ scale, x, y }: Zoom, picture: Size, area: Size): Zoom {
  if (scale <= 1) return fit;
  const fitted = Math.min(area.width / picture.width, area.height / picture.height) * scale;
  const limit = (offset: number, length: number, room: number) => {
    const reach = Math.max(0, (length * fitted - room) / 2);
    return Math.max(-reach, Math.min(reach, offset));
  };
  return { scale, x: limit(x, picture.width, area.width), y: limit(y, picture.height, area.height) };
}

/** What is at `at`, seen from the middle of the area, stays there as far as the edges allow. */
export function zoomTo(zoom: Zoom, scale: number, at: { x: number; y: number }, picture: Size, area: Size): Zoom {
  const next = Math.min(maxScale, Math.max(1, scale));
  const ratio = next / zoom.scale;
  return within({ scale: next, x: at.x - (at.x - zoom.x) * ratio, y: at.y - (at.y - zoom.y) * ratio }, picture, area);
}

export const panBy = (zoom: Zoom, dx: number, dy: number, picture: Size, area: Size) => within({ ...zoom, x: zoom.x + dx, y: zoom.y + dy }, picture, area);

/** How much a turn of the wheel enlarges. A trackpad sends a pinch as a wheel with Ctrl, in much smaller steps. */
export function wheelFactor({ deltaY, deltaMode, ctrlKey }: { deltaY: number; deltaMode: number; ctrlKey: boolean }) {
  // Pixels, lines or pages.
  const unit = [1, 32, 100][deltaMode] ?? 1;
  const step = deltaY * unit * (ctrlKey ? 0.012 : 0.002);
  return Math.exp(-Math.max(-0.35, Math.min(0.35, step)));
}
