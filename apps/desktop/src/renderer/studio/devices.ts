import type { PhoneSize } from "@octave/contracts";

/** What a phone looks like around its screen. Sizes are in the pixels of the screen. */
type Body = { kind: "edge" | "camera"; /** Of the outer corners. */ curve: number } | { kind: "home-button" };

export interface Device extends PhoneSize {
  body: Body;
}

/** The phone that a preview shows. */
export interface PhoneView {
  device: Device;
  hasFrame: boolean;
}

const iosCurve = 53;
const [ios, android]: [Device[], Device[]] = [
  [
    { id: "iphone-se", name: "iPhone SE", width: 375, height: 667, body: { kind: "home-button" } },
    { id: "iphone-15", name: "iPhone 15", width: 393, height: 852, body: { kind: "edge", curve: iosCurve } },
    { id: "iphone-15-pro-max", name: "15 Pro Max", width: 430, height: 932, body: { kind: "edge", curve: iosCurve } },
  ],
  [
    { id: "galaxy-s24", name: "Galaxy S24", width: 360, height: 780, body: { kind: "camera", curve: 35 } },
    { id: "galaxy-s24-ultra", name: "Galaxy S24 Ultra", width: 384, height: 824, body: { kind: "camera", curve: 14 } },
    { id: "pixel-8", name: "Pixel 8", width: 412, height: 915, body: { kind: "camera", curve: 47 } },
  ],
];
export const deviceGroups = [{ name: "iOS", devices: ios }, { name: "Android", devices: android }];
export const firstDevice = ios[1]!;

export const savedDevice = (size: PhoneSize): Device => ({ ...size, body: { kind: "edge", curve: 24 } });

const edge = 9;
/** The whole phone with its home button. */
const homeButtonPhone = { width: 432, height: 888, screen: { width: 375, height: 667 } };

function bezel({ device: { body }, hasFrame }: PhoneView) {
  if (!hasFrame) return { x: 0, y: 0 };
  if (body.kind !== "home-button") return { x: edge, y: edge };
  const { width, height, screen } = homeButtonPhone;
  return { x: (width - screen.width) / 2, y: (height - screen.height) / 2 };
}

/** Where the phone and its screen lie in the area. The screen keeps its own size and is only shown smaller, never larger. */
export function phoneLayout(phone: PhoneView, area: { width: number; height: number }) {
  const { device, hasFrame } = phone;
  const { x, y } = bezel(phone);
  const [width, height] = [device.width + 2 * x, device.height + 2 * y];
  // Below the phone is room for its size. A scale of zero could not be turned back into a place on the page.
  const scale = Math.max(0.01, Math.min(1, (area.width - 34) / width, (area.height - 58) / height));
  const [left, top] = [(area.width - width * scale) / 2, (area.height - height * scale) / 2];
  return {
    scale,
    phone: { left, top, width, height },
    screen: { left: left + x * scale, top: top + y * scale, width: device.width, height: device.height, radius: hasFrame && device.body.kind !== "home-button" ? device.body.curve - edge : 0 },
  };
}
