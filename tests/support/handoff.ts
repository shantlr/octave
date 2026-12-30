import type { Page } from "@playwright/test";

/** The way to Handoff: the Brief button of the toolbar, then the button at the bottom of its pane. The pane stays open. */
export async function openHandoff(page: Page) {
  const toggle = page.locator(".conversation > header").getByRole("button", { name: "Brief", exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await page.locator(".right-pane:not([data-leaving])").getByRole("button", { name: /^(Draft|Review) handoff$/ }).click();
}
