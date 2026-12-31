import type { Locator } from "@playwright/test";
import { expect, type Instance } from "./lab.ts";
import { expectNear } from "./near.ts";

/** A banner above the message field has its edges, at every width of the window, and keeps its content inside. */
export async function expectBannerAligned(octave: Instance, banner: Locator, name: string) {
  const { page } = octave;
  const resize = (width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size[0]!, size[1]!), [width, height]);
  const edges = async (locator: Locator) => {
    const { x, width } = (await locator.boundingBox())!;
    return { left: x, right: x + width };
  };
  for (const [width, height] of [[1340, 808], [900, 700], [760, 700]] as const) {
    await resize(width, height);
    await expect.poll(() => page.evaluate<number>("innerWidth")).toBe(width);
    const conversation = await edges(page.locator(".conversation"));
    const composer = await edges(page.locator(".composer"));
    expectNear(composer.left - conversation.left, conversation.right - composer.right);
    expectNear(await edges(banner), composer);
    for (const control of await banner.getByRole("button").all()) {
      const { left, right } = await edges(control);
      expect(left).toBeGreaterThan(composer.left);
      expect(right).toBeLessThan(composer.right);
    }
    await octave.screenshot(`${name}-${width}`);
  }
  await resize(1340, 808);
  await expect.poll(() => page.evaluate<number>("innerWidth")).toBe(1340);
}
