import type { Page } from "@playwright/test";
import { expect } from "./lab.ts";

/** A pane slides in. Its place, and what a click in its page meets, count only after that. */
export async function paneSettled(page: Page) {
  await expect(page.locator(".right-pane:not([data-leaving])")).toHaveCount(1);
  await expect.poll(() => page.evaluate("document.querySelector('.right-pane').getAnimations().length")).toBe(0);
}
