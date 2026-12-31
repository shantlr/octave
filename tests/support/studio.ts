import type { OctaveBridge } from "@octave/contracts";
import type { FrameLocator, Page } from "@playwright/test";

/** The live checks have a page without the rest of an instance. */
type Instance = { page: Page };

const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });

/** The screens and versions that lie on the map at their full size. */
export const cards = (octave: Instance) => studio(octave).locator(".card[data-revision]");

/** A frame that has just been created takes no clicks before it is on the screen, although its page is there already. */
export const drawn = (page: FrameLocator) => page.locator("body").evaluate(() => {
  const { requestAnimationFrame } = globalThis as unknown as { requestAnimationFrame: (run: () => void) => void };
  return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
});

/** The names of the screens on the map, in the order of their flows. */
export const screens = (octave: Instance) => studio(octave).locator(".node").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));

/** The screenshots come a moment after their screens. */
export async function mapDrawn(octave: Instance) {
  for (const card of await cards(octave).all()) await card.locator("img.picture").waitFor();
  await octave.page.waitForTimeout(700);
}

/** Pasting is in the menu of the map, or of the only mockup. */
export async function startPaste(octave: Instance) {
  await toMap(octave);
  await studio(octave).getByRole("button", { name: "More actions", exact: true }).click();
  await studio(octave).getByRole("button", { name: "Paste HTML…", exact: true }).click();
}

/** Back from the focused mode, where one mockup fills the Studio. */
export async function toMap(octave: Instance) {
  const back = studio(octave).getByRole("button", { name: "← Map", exact: true });
  if (await back.count()) await back.click();
}

/** A mockup in focused mode, by its label. Earlier versions have a tab there. */
export async function openCard(octave: Instance, label: string) {
  const shown = await cards(octave).evaluateAll((all) => all.map((card) => card.getAttribute("data-revision")!));
  const { designs } = await octave.page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace());
  const own = designs.revisions.find(({ id }) => shown.includes(id))?.discussionId;
  const directions = designs.directions.filter(({ discussionId }) => discussionId === own).sort((a, b) => a.position - b.position);
  // The tests stay below 27 directions.
  const direction = directions[label.charCodeAt(0) - 65];
  const siblings = designs.revisions.filter(({ directionId }) => directionId === direction?.id).map(({ id }) => id);
  const id = designs.revisions.find((revision) => revision.directionId === direction?.id && `${revision.number}` === label.slice(1))?.id;
  const card = (revision: string) => studio(octave).locator(`.version:has([data-revision="${revision}"])`);
  for (const revision of [id, ...siblings]) {
    if (!revision || !(await card(revision).count())) continue;
    // Whatever lies over it, such as the zoom buttons, is not what these tests are about.
    await card(revision).locator(".enter").dispatchEvent("click", { detail: 1 });
    if (revision !== id) await studio(octave).getByRole("navigation", { name: "Design versions" }).getByRole("button", { name: new RegExp(`^${label}\\b`) }).click();
    return;
  }
  throw new Error(`${label} is not on the map`);
}

/** The middle of a part of a page on the map. Playwright does not know about the scale of a page from elsewhere. */
export async function placeInPage(octave: Instance, title: string, selector: string, at = { x: 0.5, y: 0.5 }) {
  const frame = octave.page.locator(`iframe[title="${title}"]`);
  await octave.page.locator(`iframe[title="${title}"][data-ready]`).waitFor();
  const inner = await octave.page.frameLocator(`iframe[title="${title}"]`).locator(selector).first().evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
  const { box, scale } = await frame.evaluate((element) => {
    const { x, y, width } = element.getBoundingClientRect();
    return { box: { x, y }, scale: width / (element as unknown as { offsetWidth: number }).offsetWidth };
  });
  return { x: box.x + (inner.x + inner.width * at.x) * scale, y: box.y + (inner.y + inner.height * at.y) * scale };
}

/** With the real pointer, so everything that lies over the page counts. */
export async function clickInPage(octave: Instance, title: string, selector: string) {
  const { x, y } = await placeInPage(octave, title, selector);
  const { mouse } = octave.page;
  // Chromium learns with a delay where a new page is.
  for (let step = 0; step < 4; step += 1) {
    await mouse.move(x + (step % 2), y);
    await octave.page.waitForTimeout(60);
  }
  await mouse.down();
  await mouse.up();
}

/** What screen readers hear about the open design, such as "A1 is approved". */
export const approvedState = (octave: Instance) => studio(octave).locator("header").getByRole("status");

/** The button of an approved design. It takes the approval back. */
export const approvedButton = (octave: Instance, label: string) => studio(octave).getByRole("button", { name: `Remove approval for ${label}`, exact: true });

/** Only the focused mode has this, in its menu. */
export async function branch(octave: Instance, label: string) {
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
