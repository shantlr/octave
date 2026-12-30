import type { Page } from "@playwright/test";

/** The live checks have a page without the rest of an instance. */
type Instance = { page: Page };

const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });

/** Each step with the design in its flow, followed by its history while that is open. */
export const cards = (octave: Instance) => studio(octave).getByRole("article");

/** From a card to its page in the whole pane. */
export async function openCard(octave: Instance, label: string) {
  await studio(octave).getByRole("button", { name: new RegExp(`^Open ${label},`) }).first().click();
  await octave.page.getByRole("dialog", { name: `Preview of ${label}`, exact: true }).getByRole("button", { name: "Full preview ↗" }).click();
}

export async function arrange(octave: Instance, label: string, action: string) {
  await studio(octave).getByRole("button", { name: `Arrange ${label}`, exact: true }).click();
  await studio(octave).getByRole("button", { name: action, exact: true }).click();
}

/** What screen readers hear about the open design, such as "A1 is approved". */
export const approvedState = (octave: Instance) => studio(octave).locator("header").getByRole("status");

/** The button of an approved design. It takes the approval back. */
export const approvedButton = (octave: Instance, label: string) => studio(octave).getByRole("button", { name: `Remove approval for ${label}`, exact: true });

export const branch = (octave: Instance, label: string) => arrange(octave, label, `Branch ${label}`);

/** Also for a design that stands in a history, or for one that is not in its flow. */
export async function branchFromPreview(octave: Instance, label: string) {
  await studio(octave).getByRole("button", { name: "More actions", exact: true }).click();
  await studio(octave).getByRole("button", { name: `Branch ${label}`, exact: true }).click();
}

export async function circlePreview(page: Page, { x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  for (let i = 0; i <= 32; i++) {
    const angle = i * Math.PI / 16;
    await page.mouse.move(x + width / 2 + (width / 2 + 5) * Math.cos(angle), y + height / 2 + (height / 2 + 5) * Math.sin(angle));
    if (!i) await page.mouse.down();
  }
  await page.mouse.up();
}
