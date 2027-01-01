import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test, type Instance } from "../support/lab.ts";
import { openReplay } from "../support/replay.ts";
import { expectNear } from "../support/near.ts";

/** A tall sheet of numbered tiles, with details that are too small to read at fit. */
const tiles = Array.from({ length: 24 }, (_, index) => {
  const [x, y] = [(index % 4) * 400 + 20, Math.floor(index / 4) * 300 + 20];
  return `<g transform="translate(${x} ${y})"><rect width="360" height="260" rx="14" fill="hsl(${index * 15} 60% 94%)" stroke="#d5d6e6"/><text x="24" y="60" font-size="34" font-weight="bold">Tile ${index + 1}</text><text x="24" y="96" font-size="13">Small print of tile ${index + 1}</text><circle cx="290" cy="190" r="34" fill="hsl(${index * 15} 45% 55%)"/></g>`;
});
const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1800" font-family="Arial,sans-serif" fill="#22243c"><rect width="100%" height="100%" fill="white"/>${tiles.join("")}</svg>`;

interface Box { x: number; y: number; width: number; height: number }
const preview = (page: Page) => page.getByRole("dialog", { name: "Image preview" });
const picture = (page: Page) => preview(page).locator(".picture");
const boxOf = async (part: Locator) => (await part.boundingBox())!;
/** Where the image itself is, without the room that it leaves beside it at fit. */
async function sheetOn(page: Page): Promise<Box> {
  const box = await boxOf(picture(page).locator("img"));
  const scale = Math.min(box.width / 1600, box.height / 1800);
  const [width, height] = [1600 * scale, 1800 * scale];
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}
const under = (sheet: Box, at: { x: number; y: number }) => ({ x: (at.x - sheet.x) / sheet.width, y: (at.y - sheet.y) / sheet.height });
function expectSame(one: Box, other: Box) {
  for (const side of ["x", "y", "width", "height"] as const) expect(Math.abs(one[side] - other[side]), side).toBeLessThanOrEqual(1);
}
const cursor = (page: Page, value: string) => expect(picture(page)).toHaveCSS("cursor", value);
const scroll = (page: Page) => page.getByTestId("thread").evaluate((element) => element.scrollTop);
/** What a Mac trackpad sends. The browser itself turns it into a wheel event with Ctrl. */
async function pinch(page: Page, at: { x: number; y: number }, scaleFactor: number) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Input.synthesizePinchGesture", { ...at, scaleFactor, relativeSpeed: 4000, gestureSourceType: "mouse" });
  await devtools.detach();
}

async function openWithReply(octave: Instance) {
  await octave.message.fill("Show me the sheet");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.getByRole("button", { name: "Stop", exact: true })).toBeHidden({ timeout: 30_000 });
  await octave.page.getByRole("button", { name: "Enlarge sheet.svg" }).click();
}

test("the wheel, a pinch and a drag inspect a referenced image, and nothing else moves", async ({ lab }) => {
  const folder = join(lab.settings("image-zoom").profile.root, "tmp");
  const path = join(folder, "sheet.svg");
  const octave = await openReplay(lab, "image-zoom", `![Sheet](${encodeURI(path)})\n\n${"The tiles share one layout and differ in color.\n\n".repeat(40)}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path, sheet);
  const { page } = octave;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openWithReply(octave);
  await expect(picture(page).locator("img")).toHaveJSProperty("naturalWidth", 1600);
  await expect.poll(() => preview(page).evaluate((element) => element.getAnimations().length)).toBe(0);

  const heading = preview(page).locator(".heading");
  const start = { area: await boxOf(picture(page)), sheet: await sheetOn(page), heading: await boxOf(heading), scroll: await scroll(page) };
  const { area } = start;
  const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  const at = { x: middle.x + 70, y: middle.y - 90 };

  await test.step("the whole image fits, and a drag does nothing", async () => {
    expectNear(start.sheet.height, area.height);
    await cursor(page, "zoom-in");
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 80, at.y + 80, { steps: 4 });
    expectSame(await sheetOn(page), start.sheet);
    await page.mouse.up();
    await octave.screenshot("image-zoom-1-fit");
  });

  await test.step("a single image has nothing to move to", async () => {
    await page.keyboard.press("ArrowRight");
    await expect(preview(page).locator(".heading")).toHaveText("sheet.svg");
    await expect(preview(page).getByRole("button")).toHaveCount(2);
    await expect(preview(page).getByRole("img")).toHaveCount(1);
  });

  await test.step("the wheel enlarges around the pointer", async () => {
    await page.mouse.move(at.x, at.y);
    const larger = (scale: number) => expect.poll(async () => (await sheetOn(page)).width / start.sheet.width).toBeCloseTo(scale, 1);
    const before = under(await sheetOn(page), at);
    for (let turn = 0; turn < 4; turn += 1) await page.mouse.wheel(0, -120);
    await larger(Math.exp(0.96));
    // The sheet is narrower than its area at fit, and stays in the middle until it fills the width.
    const wide = under(await sheetOn(page), at);
    expectNear(wide.y, before.y);
    await page.mouse.wheel(0, -120);
    await larger(Math.exp(1.2));
    const after = under(await sheetOn(page), at);
    expectNear(after.x, wide.x);
    expectNear(after.y, before.y);
    await cursor(page, "grab");
    await octave.screenshot("image-zoom-2-open-hand");
  });

  await test.step("the image follows a drag to its edge, turns back at once, and is free after a release outside", async () => {
    const before = await sheetOn(page);
    await page.mouse.down();
    await cursor(page, "grabbing");
    await page.mouse.move(at.x - 20, at.y + 30);
    const moved = await sheetOn(page);
    expectNear(moved.x, before.x - 20);
    expectNear(moved.y, before.y + 30);
    await octave.screenshot("image-zoom-3-closed-hand");
    await page.mouse.move(at.x, area.y + area.height + 20);
    await page.mouse.move(at.x, area.y + area.height + 900);
    expectNear((await sheetOn(page)).y, area.y);
    await page.mouse.move(at.x, area.y + area.height + 885);
    expectNear((await sheetOn(page)).y, area.y - 15);
    await page.mouse.move(4, 4);
    await page.mouse.up();
    await cursor(page, "grab");
    const released = await sheetOn(page);
    await page.mouse.move(at.x, at.y);
    expectSame(await sheetOn(page), released);
    await expect(preview(page)).toBeVisible();
  });

  await test.step("a double click and zooming out both bring the fit back", async () => {
    await page.mouse.dblclick(at.x, at.y);
    expectSame(await sheetOn(page), start.sheet);
    await page.mouse.dblclick(at.x, at.y);
    await expect.poll(async () => (await sheetOn(page)).width / start.sheet.width).toBeCloseTo(3, 1);
    for (let turn = 0; turn < 8; turn += 1) await page.mouse.wheel(0, 200);
    await cursor(page, "zoom-in");
    expectSame(await sheetOn(page), start.sheet);
  });

  await test.step("a pinch works again and again, and only on the image", async () => {
    for (let round = 0; round < 3; round += 1) {
      await pinch(page, at, 2.5);
      await cursor(page, "grab");
      expect((await sheetOn(page)).width).toBeGreaterThan(start.sheet.width * 1.5);
      if (round === 0) await octave.screenshot("image-zoom-4-pinched");
      await pinch(page, at, 0.1);
      await cursor(page, "zoom-in");
      expectSame(await sheetOn(page), start.sheet);
    }
    await page.mouse.move(start.heading.x + 40, start.heading.y + 20);
    await page.mouse.wheel(0, -300);
    await pinch(page, { x: Math.round(start.heading.x + 40), y: Math.round(start.heading.y + 20) }, 2);
    expectSame(await sheetOn(page), start.sheet);
    expect(await page.evaluate(() => (globalThis as any).visualViewport.scale)).toBe(1);
    expectSame(await boxOf(heading), start.heading);
    expect(await scroll(page)).toBe(start.scroll);
  });

  await test.step("a smaller window keeps the image at its edges", async () => {
    await page.mouse.dblclick(at.x, at.y);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x, at.y + 2000);
    await page.mouse.up();
    await page.setViewportSize({ width: 800, height: 560 });
    await expect.poll(async () => (await sheetOn(page)).y - (await boxOf(picture(page))).y).toBeCloseTo(0, 0);
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  await test.step("the download has the original bytes, and reopening starts at fit", async () => {
    const copy = join(lab.root, "copy.svg");
    await octave.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
    }, copy);
    await cursor(page, "grab");
    await preview(page).getByRole("button", { name: "Download sheet.svg" }).click();
    await expect(preview(page).getByRole("status")).toHaveText("Saved");
    expect(readFileSync(copy, "utf8")).toBe(sheet);
    await page.keyboard.press("Escape");
    await expect(preview(page)).toHaveCount(0);
    // Its second click falls on the preview that the first one opened.
    await page.getByRole("button", { name: "Enlarge sheet.svg" }).dblclick();
    await expect(preview(page)).toBeVisible();
    await cursor(page, "zoom-in");
    await preview(page).getByRole("button", { name: "Close" }).click();
    await expect(preview(page)).toHaveCount(0);
  });
  expect(errors).toEqual([]);
});

test("an attachment zooms too, and a missing one only shows its status", async ({ lab }) => {
  const octave = await openReplay(lab, "attachment-zoom");
  const { page } = octave;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const choice = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  await (await choice).setFiles({ name: "sheet.svg", mimeType: "image/svg+xml", buffer: Buffer.from(sheet) });
  const open = page.getByRole("button", { name: "Preview sheet.svg" });
  await expect(open.locator("img")).toBeVisible();
  await open.click();
  await expect(picture(page).locator("img")).toHaveJSProperty("naturalWidth", 1600);
  const fitted = await boxOf(picture(page));
  await page.mouse.move(fitted.x + fitted.width / 2, fitted.y + fitted.height / 2);
  await page.mouse.wheel(0, -150);
  await cursor(page, "grab");
  await page.keyboard.press("Escape");
  await expect(preview(page)).toHaveCount(0);

  // The thumbnail stays, and the stored file behind it is gone.
  rmSync(join(octave.launch.profile.root, "data", "attachments"), { recursive: true });
  await open.click();
  await expect(preview(page).getByRole("status")).toHaveText("This image could not be loaded.");
  const missing = await boxOf(preview(page).locator(".missing"));
  const at = { x: Math.round(missing.x + missing.width / 2), y: Math.round(missing.y + missing.height / 2) };
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, -150);
  await pinch(page, at, 2);
  await page.mouse.dblclick(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 30, at.y + 30);
  await page.mouse.up();
  await expect(preview(page).getByRole("status")).toHaveText("This image could not be loaded.");
  await octave.screenshot("image-zoom-5-missing");
  await page.keyboard.press("Escape");
  await expect(preview(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});
