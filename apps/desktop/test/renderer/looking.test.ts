import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { repeatLook } from "../../src/renderer/looking.ts";

const page = Object.assign(new EventTarget(), { hidden: false, isFocused: true, hasFocus: () => page.isFocused });
let looks: number[];
let took: number;
let looking: ReturnType<typeof repeatLook>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(page, { hidden: false, isFocused: true }));
  looks = [];
  took = 0;
  const start = performance.now();
  looking = repeatLook(async () => {
    looks.push(performance.now() - start);
    if (took > 0) await new Promise((done) => setTimeout(done, took));
    return () => {};
  });
});
afterEach(() => {
  looking.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (time: number) => vi.advanceTimersByTimeAsync(time);
const focus = (isFocused: boolean) => {
  page.isFocused = isFocused;
  window.dispatchEvent(new Event(isFocused ? "focus" : "blur"));
};
const hide = (hidden: boolean) => {
  page.hidden = hidden;
  document.dispatchEvent(new Event("visibilitychange"));
};

test("looks every 2 seconds with the focus and every 10 without it", async () => {
  await pass(4000);
  expect(looks).toEqual([0, 2000, 4000]);
  await pass(1000);
  // The timer that was set before does not count any more.
  focus(false);
  await pass(8999);
  expect(looks).toEqual([0, 2000, 4000]);
  await pass(1);
  expect(looks).toEqual([0, 2000, 4000, 14_000]);
  await pass(3000);
  focus(true);
  expect(looks.at(-1)).toBe(17_000);
  await pass(2000);
  expect(looks.at(-1)).toBe(19_000);
});

test("a slow look rests ten times as long, whatever the focus", async () => {
  took = 1500;
  await pass(2000);
  // The next one is slow, and ends at 3500.
  await pass(1500);
  expect(looks).toEqual([0, 2000]);
  await pass(14_999);
  expect(looks).toEqual([0, 2000]);
  await pass(1);
  expect(looks).toEqual([0, 2000, 18_500]);
});

test("does nothing while hidden, and looks at once when the window is back", async () => {
  await pass(500);
  hide(true);
  await pass(60_000);
  looking.lookNow();
  await pass(60_000);
  expect(looks).toEqual([0]);
  took = 100;
  hide(false);
  focus(true);
  await pass(100);
  // Both events are answered by one look.
  expect(looks).toEqual([0, 120_500]);
  await pass(2000);
  expect(looks).toHaveLength(3);
});

test("a return during a slow look is answered by one more", async () => {
  took = 3000;
  await pass(2000);
  focus(false);
  await pass(500);
  focus(true);
  await pass(2500);
  // The one that ends now began before the return.
  expect(looks).toEqual([0, 2000, 5000]);
});

test("an event during a look is answered by one more, and nothing follows a stop", async () => {
  took = 100;
  await pass(2050);
  looking.lookNow();
  looking.lookNow();
  await pass(50);
  expect(looks).toEqual([0, 2000, 2100]);
  looking.stop();
  await pass(60_000);
  focus(true);
  hide(false);
  expect(looks).toHaveLength(3);
});
