import type { Locator } from "@playwright/test";
import { expect, type Instance } from "./lab.ts";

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
    if (width === 1340) expect(composer.right - composer.left).toBe(810);
    else expect(composer).toEqual({ left: conversation.left + 24, right: conversation.right - 24 });
    expect(await edges(banner), `${name} at ${width}px`).toEqual(composer);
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
