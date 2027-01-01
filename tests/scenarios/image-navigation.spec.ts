import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test, type Instance } from "../support/lab.ts";
import { openReplay } from "../support/replay.ts";

const drawing = (title: string, hue: number, width = 1280, height = 800) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Arial,sans-serif" fill="#22243c"><rect width="100%" height="100%" fill="white"/><rect width="${width / 5}" height="100%" fill="hsl(${hue} 60% 94%)"/>${[0, 1, 2, 3].map((row) => `<rect x="${width / 4}" y="${110 + row * 150}" width="${width * 0.68}" height="120" rx="16" fill="hsl(${hue} 50% 96%)"/><rect x="${width * 0.8}" y="${150 + row * 150}" width="${width / 14}" height="34" rx="17" fill="hsl(${hue} 45% 55%)"/>`).join("")}<text x="${width / 4}" y="70" font-size="30" font-weight="bold">${title}</text></svg>`;

const preview = (page: Page) => page.getByRole("dialog", { name: "Image preview" });
const picture = (page: Page) => preview(page).locator(".picture");
const count = (page: Page) => preview(page).locator(".count");
const button = (page: Page, name: string) => preview(page).getByRole("button", { name, exact: true });
const names = (page: Page) => preview(page).locator(".filmstrip button").evaluateAll((all) => all.map((one) => one.title));
const stop = (octave: Instance) => octave.page.getByRole("button", { name: "Stop", exact: true });

/** Everything that says which image it is. */
async function expectShown(page: Page, name: string, place: string) {
  await expect(preview(page).locator(".heading strong")).toHaveText(name);
  await expect(picture(page).getByRole("img", { name })).toBeVisible();
  await expect(count(page)).toHaveText(place);
  await expect(button(page, `Download ${name}`)).toBeVisible();
  await expect(preview(page).locator('[aria-current="true"]')).toHaveAttribute("title", name);
}
const isFitted = (page: Page) => expect(picture(page)).toHaveCSS("cursor", "zoom-in");
const isEnlarged = (page: Page) => expect(picture(page)).toHaveCSS("cursor", "grab");

async function ask(octave: Instance, text: string) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
}

test("the preview moves between the images of a turn, also while more arrive", async ({ lab }) => {
  const folder = join(lab.settings("image-navigation").profile.root, "tmp");
  const at = (name: string) => encodeURI(join(folder, name));
  const reply = `Before:\n\n![Before](${at("before.svg")})\n\nAfter:\n\n![After](${at("after.svg")})\n\nIn the dark:\n\n![Dark](${at("dark.svg")})\n\nOn a phone:\n\n![Phone](${at("phone.svg")})\n\nNot these: ![Damaged](${at("damaged.png")}) ![Gone](${at("gone.png")})\n\nOnce more, after:\n\n![After](${at("after.svg")})\n\n${"The groups are calmer and share one layout. ".repeat(350)}`;
  const octave = await openReplay(lab, "image-navigation", reply);
  const { page } = octave;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "before.svg"), drawing("Before", 220));
  writeFileSync(join(folder, "after.svg"), drawing("After", 250));
  writeFileSync(join(folder, "phone.svg"), drawing("Phone", 160, 390, 844));
  writeFileSync(join(folder, "damaged.png"), "not a picture");

  await test.step("an image that arrives joins in its place, and the one that is shown stays as it is", async () => {
    await ask(octave, "Show me before and after");
    await expect(octave.reply.getByRole("button", { name: "Enlarge after.svg" })).toHaveCount(2);
    await octave.reply.getByRole("button", { name: "Enlarge after.svg" }).first().click();
    await expectShown(page, "after.svg", "2 of 3");
    await expect.poll(() => preview(page).evaluate((element) => element.getAnimations().length)).toBe(0);
    const { x, y, width, height } = (await picture(page).boundingBox())!;
    await page.mouse.move(x + width / 2 + 60, y + height / 2);
    await page.mouse.wheel(0, -240);
    await isEnlarged(page);
    const image = await picture(page).locator("img").boundingBox();
    // The reply names this one already, and it is there by the end.
    await expect(stop(octave)).toBeAttached();
    writeFileSync(join(folder, "dark.svg"), drawing("Dark", 280));
    await expect(stop(octave)).toHaveCount(0, { timeout: 30_000 });
    await expectShown(page, "after.svg", "2 of 4");
    expect(await names(page)).toEqual(["before.svg", "after.svg", "dark.svg", "phone.svg"]);
    await isEnlarged(page);
    expect(await picture(page).locator("img").boundingBox()).toEqual(image);
  });

  await test.step("the next image of the same size starts fitted, and the wheel never changes the image", async () => {
    await page.keyboard.press("ArrowRight");
    await expectShown(page, "dark.svg", "3 of 4");
    await isFitted(page);
    for (const by of [-300, 900]) await page.mouse.wheel(0, by);
    await page.mouse.wheel(300, 0);
    await isFitted(page);
    await expectShown(page, "dark.svg", "3 of 4");
    await page.mouse.move(2, 2);
    await octave.screenshot("image-navigation-1-turn");
  });

  await test.step("the buttons, the arrow keys and the thumbnails end at the first and the last image", async () => {
    await expect(button(page, "Previous image")).toHaveAttribute("title", "Previous image (←)");
    await expect(button(page, "Next image")).toHaveAttribute("title", "Next image (→)");
    await button(page, "Next image").click();
    await expectShown(page, "phone.svg", "4 of 4");
    await expect(button(page, "Next image")).toBeDisabled();
    await page.keyboard.press("ArrowRight");
    await expectShown(page, "phone.svg", "4 of 4");
    await octave.screenshot("image-navigation-2-last");
    // The button that had the focus is disabled now.
    await page.keyboard.press("ArrowLeft");
    await expectShown(page, "dark.svg", "3 of 4");
    await button(page, "Show before.svg").click();
    await expectShown(page, "before.svg", "1 of 4");
    await expect(button(page, "Previous image")).toBeDisabled();
    await page.keyboard.press("ArrowLeft");
    await expectShown(page, "before.svg", "1 of 4");
    await page.keyboard.press("ArrowRight");
    await expectShown(page, "after.svg", "2 of 4");
    await expect(button(page, "Show after.svg")).toBeFocused();
    await button(page, "Previous image").click();
    await expectShown(page, "before.svg", "1 of 4");
  });

  await test.step("the download belongs to the image that is shown, and so does its message", async () => {
    const copy = join(lab.root, "copy.svg");
    await octave.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
    }, copy);
    const next = (await button(page, "Next image").boundingBox())!;
    await button(page, "Download before.svg").click();
    await expect(preview(page).getByText("Saved")).toBeVisible();
    expect(await button(page, "Next image").boundingBox()).toEqual(next);
    expect(readFileSync(copy, "utf8")).toBe(drawing("Before", 220));
    await page.keyboard.press("ArrowRight");
    await expect(preview(page).getByText("Saved")).toHaveCount(0);
    await button(page, "Download after.svg").click();
    await expect(preview(page).getByText("Saved")).toBeVisible();
    expect(readFileSync(copy, "utf8")).toBe(drawing("After", 250));
  });

  await test.step("Escape closes only the preview, and another turn has its own images", async () => {
    await page.keyboard.press("Escape");
    await expect(preview(page)).toHaveCount(0);
    await ask(octave, "And once more");
    await expect(octave.reply).toHaveCount(2);
    await expect(stop(octave)).toHaveCount(0, { timeout: 30_000 });
    // The arrow keys must not move the cursor in the draft.
    await octave.message.fill("Next");
    await octave.reply.last().getByRole("button", { name: "Enlarge after.svg" }).last().click();
    await expectShown(page, "after.svg", "2 of 4");
    await page.keyboard.press("ArrowLeft");
    await expectShown(page, "before.svg", "1 of 4");
    await page.keyboard.press("Escape");
    await expect(preview(page)).toHaveCount(0);
    await octave.message.focus();
    await page.keyboard.type("!");
    await expect(octave.message).toHaveValue("Next!");
  });
  expect(errors).toEqual([]);
});

test("a long filmstrip scrolls and keeps the current image in view", async ({ lab }) => {
  const folder = join(lab.settings("image-strip").profile.root, "tmp");
  const files = Array.from({ length: 24 }, (_, index) => `concept-${index + 1}.svg`);
  const octave = await openReplay(lab, "image-strip", files.map((name) => `![Concept](${encodeURI(join(folder, name))})`).join("\n\n"));
  const { page } = octave;
  mkdirSync(folder, { recursive: true });
  files.forEach((name, index) => writeFileSync(join(folder, name), drawing(`Concept ${index + 1}`, index * 15)));
  await ask(octave, "Show me concepts");
  await expect(stop(octave)).toBeHidden({ timeout: 30_000 });
  await octave.reply.getByRole("button", { name: "Enlarge concept-1.svg" }).click();
  await expectShown(page, "concept-1.svg", "1 of 24");
  await expect(button(page, "Show concept-1.svg")).toBeFocused();
  const [around, inside] = await Promise.all([preview(page), picture(page)].map((part) => part.evaluate((element) => (element as unknown as { offsetWidth: number }).offsetWidth)));
  expect(inside).toBe(around);
  const current = preview(page).locator('[aria-current="true"]');
  for (let step = 1; step < files.length; step += 1) {
    await page.keyboard.press("ArrowRight");
    await expectShown(page, files[step]!, `${step + 1} of 24`);
    await expect(current).toBeInViewport({ ratio: 1 });
    await expect(current).toBeFocused();
    if (step === 11) await octave.screenshot("image-navigation-3-many");
  }
  await page.setViewportSize({ width: 480, height: 620 });
  await button(page, "Previous image").click();
  await expect(current).toBeInViewport({ ratio: 1 });
  for (const part of [button(page, "Next image"), button(page, "Close"), picture(page)]) await expect(part).toBeInViewport({ ratio: 1 });
  await octave.screenshot("image-navigation-4-narrow");
});

test("an attached file that is gone leaves the filmstrip, and the others can still be reached", async ({ lab }) => {
  const octave = await openReplay(lab, "image-gone");
  const { page } = octave;
  const choice = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  await (await choice).setFiles(["one", "two", "three"].map((name, index) => ({ name: `${name}.svg`, mimeType: "image/svg+xml", buffer: Buffer.from(drawing(name, index * 90)) })));
  await expect(page.locator(".composer .attachment-image img")).toHaveCount(3);
  const attachments = join(octave.launch.profile.root, "data", "attachments");
  const two = readdirSync(attachments, { recursive: true, encoding: "utf8" }).find((path) => path.endsWith("two.svg"))!;
  rmSync(join(attachments, two));
  await page.getByRole("button", { name: "Preview two.svg" }).click();
  await expect(preview(page).getByText("This image could not be loaded.")).toBeVisible();
  await octave.screenshot("image-navigation-5-gone");
  await page.keyboard.press("ArrowRight");
  await expect(count(page)).toHaveText("2 of 2");
  await expect(picture(page).getByRole("img", { name: "three.svg" })).toBeVisible();
  expect(await names(page)).toEqual(["one.svg", "three.svg"]);
});
