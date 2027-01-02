import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { maxImageBytes, maxOpenedImageBytes } from "@octave/contracts";
import { expect, type Instance } from "./lab.ts";
import { paneSettled } from "./right-pane.ts";

const mebibyte = 1024 * 1024;
const chunk = (name: string, data: Buffer) => {
  const head = Buffer.alloc(8, name);
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};

/** A made-up screenshot that any viewer can open. A chunk that decoders skip brings it to the wanted size. */
async function screenshotOf({ page }: Instance, size: number) {
  const drawn = Buffer.from(await page.evaluate(() => {
    const { document } = globalThis as unknown as { document: { createElement(name: string): any } };
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width: 1600, height: 900 });
    const context = canvas.getContext("2d");
    const background = context.createLinearGradient(0, 0, 1600, 900);
    background.addColorStop(0, "#191a37");
    background.addColorStop(1, "#504578");
    context.fillStyle = background;
    context.fillRect(0, 0, 1600, 900);
    context.fillStyle = "white";
    context.textAlign = "center";
    context.font = "28px system-ui";
    context.fillText("DAILY PHRASE", 800, 390);
    context.font = "italic 74px Georgia";
    context.fillText("“Take the scenic route.”", 800, 490);
    return canvas.toDataURL("image/webp").split(",")[1] as string;
  }), "base64");
  const canvas = Buffer.alloc(10);
  canvas.writeUIntLE(1600 - 1, 4, 3);
  canvas.writeUIntLE(900 - 1, 7, 3);
  // The canvas can have written an extended file itself.
  const picture = drawn.toString("latin1", 12, 16) === "VP8X" ? drawn.subarray(12) : Buffer.concat([chunk("VP8X", canvas), drawn.subarray(12)]);
  const body = Buffer.concat([Buffer.from("WEBP"), picture, chunk("FILL", Buffer.alloc(size - 8 - 4 - picture.length - 8, 7))]);
  const bytes = chunk("RIFF", body);
  expect(bytes.length).toBe(size);
  return bytes;
}

/** Counts the loads above the limit, and lets them wait. */
async function holdLoads({ app }: Instance) {
  await app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const shared = Object.assign(globalThis, { loads: [] as Array<() => void>, hold: "once" });
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      if (input.type === "review.preview" && input.image === shared.hold) await new Promise<void>((resume) => shared.loads.push(resume));
      return original(event, input);
    });
  });
  return {
    hold: (image: string) => app.evaluate((_, next) => { (globalThis as any).hold = next; }, image),
    count: () => app.evaluate(() => (globalThis as any).loads.length as number),
    release: (index: number) => app.evaluate((_, at) => (globalThis as any).loads[at](), index),
  };
}

/** The reply shows `phrase.webp` as an image, which did not exist by its end. */
export async function checkLargeImages(octave: Instance, path: string, session: string, says = { changed: "The image changed or could not be read.", missing: "could not be found" }) {
  const { app, page } = octave;
  const pane = page.getByRole("complementary", { name: "File preview" });
  const link = page.getByRole("button", { name: "Phrase (image unavailable)" });
  const button = (name: string) => pane.getByRole("button", { name, exact: true });
  const picture = pane.getByRole("button", { name: "Enlarge phrase.webp" });
  const warning = pane.getByRole("alert");
  const shoot = async (name: string) => {
    await page.mouse.move(2, 2);
    await page.screenshot({ path: `test-reports/screenshots/large-image-${session}-${name}.png`, animations: "disabled", scale: "css" });
  };
  const open = async () => {
    await link.click();
    await paneSettled(page);
  };
  const close = async () => {
    await button("Close file preview").click();
    await expect(pane).toHaveCount(0);
  };
  const replace = (bytes: Buffer) => {
    writeFileSync(path + ".next", bytes);
    renameSync(path + ".next", path);
  };
  const isShown = () => expect(picture.locator("img")).toHaveJSProperty("naturalWidth", 1600, { timeout: 30_000 });

  mkdirSync(dirname(path), { recursive: true });
  const normal = await screenshotOf(octave, maxImageBytes + 2);
  const limit = await screenshotOf(octave, maxOpenedImageBytes);
  const large = await screenshotOf(octave, 78 * mebibyte);
  await expect(link).toBeVisible({ timeout: 30_000 });

  // Just above what loads by itself.
  replace(normal);
  await open();
  await isShown();
  await shoot("opened");
  const copy = path + ".copy";
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, copy);
  await button("Download phrase.webp").click();
  await expect(pane.getByRole("status")).toHaveText("Saved");
  expect(readFileSync(copy).equals(normal)).toBe(true);
  rmSync(copy);
  await picture.click();
  const viewer = page.getByRole("dialog", { name: "Image preview" });
  await expect(viewer.locator(".picture img")).toHaveJSProperty("naturalWidth", 1600);
  await expect.poll(() => viewer.evaluate((element) => element.getAnimations().length)).toBe(0);
  await shoot("viewer");
  await viewer.getByRole("button", { name: "Download phrase.webp" }).click();
  await expect.poll(() => existsSync(copy) && readFileSync(copy).equals(normal)).toBe(true);
  rmSync(copy);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  // The conversation did not get it, and nothing was saved.
  await expect(link).toBeVisible();
  const images = join(octave.launch.profile.root, "data/transcript-images");
  expect(existsSync(images) ? readdirSync(images) : []).toEqual([]);
  await close();

  // The limit itself, and one byte above.
  replace(limit);
  await open();
  await isShown();
  await close();
  appendFileSync(path, "x");
  const loads = await holdLoads(octave);
  await open();
  await expect(warning).toContainText("This image is 50.1 MB. The preview limit is 50 MB.");
  await expect(warning).toContainText("Opening it once may use a lot of memory.");
  await expect(picture).toHaveCount(0);

  // A retry looks at the file again.
  replace(large);
  await loads.hold("retry");
  await button("Retry").click();
  await expect(pane).toContainText("Checking file size…");
  await shoot("checking");
  await loads.release(0);
  await expect(warning).toContainText("This image is 78 MB. The preview limit is 50 MB.");
  await shoot("warning");

  // Any number of clicks is one load, and another one waits for the end of a cancelled one.
  await loads.hold("once");
  await button("Preview anyway").evaluate((element) => { for (let index = 0; index < 3; index++) (element as unknown as { click(): void }).click(); });
  await expect(pane).toContainText("Loading image…");
  await shoot("loading");
  await button("Cancel").click();
  await expect(warning).toContainText("78 MB");
  await button("Preview anyway").click();
  await expect(button("Cancel")).toBeVisible();
  expect(await loads.count()).toBe(2);
  await loads.release(1);
  await expect.poll(loads.count).toBe(3);
  await expect(picture).toHaveCount(0);
  await loads.release(2);
  await isShown();
  await shoot("once");
  await picture.click();
  await expect(viewer.locator(".picture img")).toHaveJSProperty("naturalWidth", 1600);
  await page.keyboard.press("Escape");
  await expect(link).toBeVisible();
  expect(existsSync(images) ? readdirSync(images) : []).toEqual([]);
  await close();

  // It counted once, and a closed pane forgets it.
  await open();
  await expect(warning).toContainText("78 MB");
  await button("Preview anyway").click();
  await expect.poll(loads.count).toBe(4);
  await close();
  await loads.release(3);
  await open();
  await expect(warning).toContainText("78 MB");

  // Another file of the same size took its place after the question.
  await loads.hold("nothing");
  replace(large);
  await button("Preview anyway").click();
  await expect(warning).toContainText(says.changed);
  await expect(button("Preview anyway")).toHaveCount(0);
  await shoot("changed");
  await button("Retry").click();
  await expect(warning).toContainText("78 MB");
  rmSync(path);
  await button("Preview anyway").click();
  await expect(warning).toContainText(says.missing);
  replace(normal);
  await button("Retry").click();
  await isShown();
  expect(readFileSync(path).equals(normal)).toBe(true);
}
