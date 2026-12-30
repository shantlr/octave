import type { Locator } from "@playwright/test";
import { expect } from "./lab.ts";

/** How tall the fades of the messages are now, as drawn in a frame of their own. */
export const fadesOf = (thread: Locator) =>
  thread.evaluate(async (element) => {
    const page = globalThis as any;
    await new Promise((resolve) => page.requestAnimationFrame(() => page.requestAnimationFrame(resolve)));
    const style = page.getComputedStyle(element);
    const [top, bottom] = ["--fade-top", "--fade-bottom"].map((name) => Math.round(parseFloat(style.getPropertyValue(name))));
    return { top, bottom };
  });

/** Something that is in view, with no part of it in a fade. */
export async function expectClear(thread: Locator, part: Locator) {
  await expect.poll(async () => {
    const { top, bottom } = await fadesOf(thread);
    const [pane, box] = [(await thread.boundingBox())!, (await part.boundingBox())!];
    return { above: Math.max(0, pane.y + top! - box.y), below: Math.max(0, box.y + box.height - (pane.y + pane.height - bottom!)) };
  }).toEqual({ above: 0, below: 0 });
}
