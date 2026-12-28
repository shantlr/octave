import { expect, test } from "vitest";
import { deviceGroups, phoneLayout, savedDevice } from "../src/renderer/studio/devices.ts";

const devices = [...deviceGroups.flatMap(({ devices }) => devices), savedDevice({ id: "s", name: "Tiny", width: 120, height: 90 }), savedDevice({ id: "t", name: "Wall", width: 10_000, height: 40 })];
const areas = [{ width: 900, height: 1400 }, { width: 560, height: 640 }, { width: 250, height: 180 }, { width: 0, height: 0 }];

test("the screen keeps its size in every area, with and without a frame", () => {
  for (const device of devices) for (const area of areas) for (const hasFrame of [true, false]) {
    const { scale, screen } = phoneLayout({ device, hasFrame }, area);
    expect(screen).toMatchObject({ width: device.width, height: device.height });
    expect(scale).toBeGreaterThan(0);
    expect(scale).toBeLessThanOrEqual(1);
  }
});

test("the whole phone is centered inside the area, and its screen inside the phone", () => {
  for (const device of devices.slice(0, -1)) for (const area of areas.slice(0, 3)) for (const hasFrame of [true, false]) {
    const { scale, phone, screen } = phoneLayout({ device, hasFrame }, area);
    expect(phone.left).toBeGreaterThan(0);
    expect(phone.top).toBeGreaterThan(0);
    expect(phone.left + (phone.width * scale) / 2).toBeCloseTo(area.width / 2);
    expect(phone.top + (phone.height * scale) / 2).toBeCloseTo(area.height / 2);
    expect(screen.left + (screen.width * scale) / 2).toBeCloseTo(area.width / 2);
    expect(screen.top + (screen.height * scale) / 2).toBeCloseTo(area.height / 2);
    if (!hasFrame) expect(screen).toMatchObject({ left: phone.left, top: phone.top, radius: 0 });
  }
});
