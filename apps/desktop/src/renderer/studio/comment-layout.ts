import type { Box } from "./inspector-messages.ts";

interface Size {
  width: number;
  height: number;
}
interface Point {
  x: number;
  y: number;
}

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
const pinSize = 25;
const edge = 8;

/** The middle of each pin: the upper right corner of its element, inside of the screen that shows the page. Pins that would cover each other stand in a row. */
export function pinPlaces(boxes: (Box | undefined)[], screen: Box): (Point | undefined)[] {
  const taken: Point[] = [];
  return boxes.map((box) => {
    if (!box) return undefined;
    const half = pinSize / 2 + 1;
    const pin = { x: clamp(box.x + box.width, screen.x + half, screen.x + screen.width - half), y: clamp(box.y, screen.y + half, screen.y + screen.height - half) };
    const isFree = () => taken.every(({ x, y }) => Math.abs(x - pin.x) >= pinSize - 5 || Math.abs(y - pin.y) >= pinSize - 5);
    while (!isFree() && pin.x - pinSize >= screen.x + half) pin.x -= pinSize;
    taken.push(pin);
    return pin;
  });
}

/** Next to the element where there is room, else below or above it. Without an element in sight, at the bottom. */
export function besideBox(box: Box | undefined, { width, height }: Size, area: Size): Point {
  const within = ({ x, y }: Point) => ({ x: clamp(x, edge, Math.max(edge, area.width - width - edge)), y: clamp(y, edge, Math.max(edge, area.height - height - edge)) });
  if (!box) return within({ x: (area.width - width) / 2, y: area.height });
  const gap = 16;
  const right = box.x + box.width + gap;
  if (right + width + edge <= area.width) return within({ x: right, y: box.y - edge });
  if (box.x - gap - width >= edge) return within({ x: box.x - gap - width, y: box.y - edge });
  const below = box.y + box.height + gap;
  return within({ x: box.x + box.width - width, y: below + height + edge <= area.height ? below : box.y - gap - height });
}
