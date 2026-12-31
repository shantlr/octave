import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Locator } from "@playwright/test";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";
import { expectNear } from "../support/near.ts";

type Window = { octave: OctaveBridge };

const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const tools = (octave: Instance) => studio(octave).getByRole("group", { name: "Device and frame" });
const picker = (octave: Instance) => tools(octave).getByRole("button", { name: /^Device, / });
const frameToggle = (octave: Instance) => tools(octave).getByRole("button", { name: "Phone frame" });
const list = (octave: Instance) => studio(octave).locator(".devices");
const saved = (octave: Instance) => list(octave).getByRole("group", { name: "Saved sizes" });
const dialog = (octave: Instance) => octave.page.getByRole("dialog", { name: "New custom size" });
const field = (octave: Instance, name: string) => dialog(octave).getByLabel(name);
const screenOf = (octave: Instance) => studio(octave).locator(".preview iframe");
const body = (octave: Instance) => studio(octave).locator(".phone-body");
const app = (octave: Instance) => octave.page.frameLocator('iframe[title="Preview of A1"]');
const box = async (target: Locator) => (await target.boundingBox())!;
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height]);
/** What the page itself is told, which decides how a responsive page looks. */
const viewport = (octave: Instance) => app(octave).locator("html").evaluate(() => { const { innerWidth, innerHeight } = globalThis as unknown as { innerWidth: number; innerHeight: number }; return [innerWidth, innerHeight]; });
/** Grows when the page loads again. */
const start = (octave: Instance) => app(octave).locator("html").evaluate(() => performance.timeOrigin);

/** Where a part of the page is on the screen, from its own place and the scale of its frame. */
async function seen(octave: Instance, target: Locator) {
  const frame = await box(screenOf(octave));
  const inside = await target.evaluate((element) => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; });
  const scale = frame.width / (await viewport(octave))[0]!;
  return { x: frame.x + inside.x * scale, y: frame.y + inside.y * scale, width: inside.width * scale, height: inside.height * scale };
}

const appPage = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>
* { box-sizing: border-box } body { margin: 0; background: #faf9f3; color: #213e34; font: 16px system-ui }
main { padding: 48px 20px 110px } h1 { margin: 0 0 16px; font: 40px Georgia } article { margin: 0 0 14px; padding: 22px; border-radius: 20px; color: #fff; background: #183e35 }
button { padding: 12px 18px; border: 0; border-radius: 24px; font: 600 15px system-ui; background: #e3ead2 } nav { position: fixed; inset: auto 0 0; padding: 18px 30px 28px; display: flex; justify-content: space-between; background: #fff; border-top: 1px solid #ddd }
@media (min-width: 700px) { main { display: grid; grid-template-columns: 1fr 1fr; gap: 16px } h1 { grid-column: 1 / -1 } }
</style></head><body><main><h1>Garden plan</h1>${["Tomatoes", "Beans", "Herbs", "Squash", "Berries", "Lettuce", "Carrots"].map((name) => `<article><h2>${name}</h2><p>Water twice a week</p></article>`).join("")}<button id="last">Add a bed</button></main><nav><span>Beds</span><span>Tasks</span><span>Shop</span></nav><script src="script.js"></script></body></html>`;

async function open(lab: Lab, name: string) {
  const octave = await lab.open(name);
  await resize(octave, 1500, 900);
  await octave.row("Octave", "Agent diagnostics").click();
  const folder = join(lab.root, "profiles", name, "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio", "garden", "v1");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.html"), appPage);
  writeFileSync(join(folder, "script.js"), 'document.querySelector("#last").onclick = (event) => { event.target.textContent = "Added"; };');
  writeFileSync(join(folder, "design.json"), JSON.stringify({ title: "Garden plan" }));
  await octave.message.fill("Make a garden app");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble")).toHaveCount(1);
  await octave.finishLatest(4);
  await octave.page.locator(".reply-designs button").first().click();
  await paneSettled(octave.page);
  await expect(app(octave).getByRole("heading", { name: "Garden plan" })).toBeVisible();
  return octave;
}

async function choose(octave: Instance, name: string | RegExp) {
  await picker(octave).click();
  await list(octave).getByRole("button", { name }).click();
  await expect(list(octave)).toBeHidden();
}

async function addSize(octave: Instance, name: string, width: string, height: string) {
  await picker(octave).click();
  await list(octave).getByRole("button", { name: "Add custom size" }).click();
  await expect(field(octave, "Name")).toBeFocused();
  await field(octave, "Name").fill(name);
  await field(octave, "Width (px)").fill(width);
  await field(octave, "Height (px)").fill(height);
}

test("Phone shows a mockup on the screen of a device, and the other widths stay as they were", async ({ lab }) => {
  const octave = await open(lab, "phone-devices");
  const { page: window } = octave;
  const loaded = await start(octave);

  await test.step("only Phone has a device and a frame", async () => {
    await expect(tools(octave)).toHaveCount(0);
    await inStudio(octave, "Phone").click();
    await expect(picker(octave)).toHaveText("iPhone 15");
    await expect(frameToggle(octave)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => viewport(octave)).toEqual([393, 852]);
    const [device, frame] = [await box(picker(octave)), await box(frameToggle(octave))];
    expect(Math.abs(device.x + device.width - frame.x)).toBeLessThanOrEqual(1);
    expect([device.y, device.height]).toEqual([frame.y, frame.height]);
    await octave.screenshot("100-phone");
  });

  await test.step("the list has the built-in devices by system", async () => {
    await picker(octave).click();
    const devices = (name: string) => list(octave).getByRole("group", { name }).getByRole("button");
    await expect(devices("iOS")).toHaveText(["iPhone SE 375 × 667", "iPhone 15 393 × 852", "15 Pro Max 430 × 932"]);
    await expect(devices("Android")).toHaveText(["Galaxy S24 360 × 780", "Galaxy S24 Ultra 384 × 824", "Pixel 8 412 × 915"]);
    await expect(saved(octave)).toHaveCount(0);
    await octave.screenshot("101-devices");
    await window.keyboard.press("Escape");
    await expect(list(octave)).toBeHidden();
  });

  await test.step("the frame goes and comes back without a change of the device", async () => {
    await frameToggle(octave).click();
    await expect(frameToggle(octave)).toHaveAttribute("aria-pressed", "false");
    await expect(frameToggle(octave)).toHaveAttribute("title", "Show frame");
    await expect(body(octave)).toHaveAttribute("data-body", "none");
    await expect(picker(octave)).toHaveText("iPhone 15");
    expect(await viewport(octave)).toEqual([393, 852]);
    await octave.screenshot("102-no-frame");
  });

  await test.step("Auto and Desktop hide both, and Phone brings back the same device and frame", async () => {
    await choose(octave, /^Pixel 8/);
    await expect.poll(() => viewport(octave)).toEqual([412, 915]);
    for (const [name, wide] of [["Auto", false], ["Desktop", true]] as const) {
      await inStudio(octave, name).click();
      await expect(tools(octave)).toHaveCount(0);
      await expect(body(octave)).toHaveCount(0);
      const area = await box(studio(octave).locator(".preview"));
      await expect.poll(async () => (await viewport(octave))[0]).toBe(wide ? 1280 : area.width);
      const page = await box(screenOf(octave));
      expect([page.x, page.y]).toEqual([area.x, area.y]);
      expectNear(page.height, area.height);
    }
    await inStudio(octave, "Phone").click();
    await expect(picker(octave)).toHaveText("Pixel 8");
    await expect(frameToggle(octave)).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => viewport(octave)).toEqual([412, 915]);
    await frameToggle(octave).click();
  });

  await test.step("each device has its own body", async () => {
    for (const [name, width, height, kind] of [["iPhone SE", 375, 667, "home-button"], ["15 Pro Max", 430, 932, "edge"], ["Galaxy S24 Ultra", 384, 824, "camera"], ["Galaxy S24", 360, 780, "camera"]] as const) {
      await choose(octave, new RegExp(`^${name} \\d`));
      await expect.poll(() => viewport(octave)).toEqual([width, height]);
      await expect(body(octave)).toHaveAttribute("data-body", kind);
      await octave.screenshot(`103-${name.toLowerCase().replaceAll(" ", "-")}`);
    }
  });

  await test.step("a smaller Studio shows the same screen in small, where the page still scrolls and takes clicks", async () => {
    const before = await box(screenOf(octave));
    await resize(octave, 1300, 620);
    await expect.poll(async () => (await box(screenOf(octave))).height).toBeLessThan(before.height);
    expect(await viewport(octave)).toEqual([360, 780]);
    const [area, phone] = [await box(studio(octave).locator(".preview")), await box(body(octave))];
    for (const [from, size, inner, innerSize] of [[area.x, area.width, phone.x, phone.width], [area.y, area.height, phone.y, phone.height]] as const) {
      expect(inner).toBeGreaterThan(from);
      expect(inner + innerSize).toBeLessThan(from + size);
    }
    const button = app(octave).getByRole("button");
    await expect(button).not.toBeInViewport();
    await screenOf(octave).hover();
    await expect(async () => {
      await window.mouse.wheel(0, 3000);
      await expect(button).toBeInViewport({ timeout: 300 });
    }).toPass();
    // Playwright does not count the scale of a frame, so the pointer goes there by itself.
    const at = await seen(octave, button);
    await window.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await expect(button).toHaveText("Added");
    await octave.screenshot("104-scrolled");
  });

  await test.step("a comment finds its element inside of the phone", async () => {
    await inStudio(octave, "Comment").click();
    const target = await seen(octave, app(octave).getByRole("button"));
    await window.mouse.move(target.x + 4, target.y + target.height / 2, { steps: 3 });
    const mark = studio(octave).locator(".comment-box").last();
    await expect.poll(async () => {
      const found = await box(mark);
      return Math.max(Math.abs(found.x - target.x), Math.abs(found.y - target.y), Math.abs(found.width - target.width));
    }).toBeLessThanOrEqual(2);
    await window.mouse.click(target.x + 4, target.y + target.height / 2);
    await window.getByRole("textbox", { name: "Comment on element" }).fill("Make it wider");
    await octave.screenshot("105-comment");
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
  });

  expect(await start(octave), "the page was never loaded again").toBe(loaded);
  await octave.quit();
});

test("a named size is applied at once and stays for every project", async ({ lab }) => {
  const octave = await open(lab, "phone-sizes");
  const { page: window } = octave;
  await inStudio(octave, "Phone").click();

  await test.step("a size needs a name and whole numbers, and Cmd+Enter works as the button does", async () => {
    await addSize(octave, "", "", "");
    await expect(dialog(octave).getByRole("button", { name: "Add & apply" })).toHaveText(/↵/);
    await octave.screenshot("106-new-size");
    const problem = dialog(octave).getByRole("alert");
    await dialog(octave).getByRole("button", { name: "Cancel" }).focus();
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(problem).toHaveText("Enter a name.");
    await expect(field(octave, "Name")).toBeFocused();
    await field(octave, "Name").fill("Pocket phone");
    await dialog(octave).getByRole("button", { name: "Add & apply" }).click();
    await expect(problem).toHaveText("Use whole numbers greater than zero.");
    await expect(field(octave, "Width (px)")).toBeFocused();
    for (const [width, text] of [["320.5", "Use whole numbers greater than zero."], ["20000", "Use at most 10,000 pixels."]] as const) {
      await field(octave, "Width (px)").fill(width);
      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(problem).toHaveText(text);
    }
    await octave.screenshot("107-problem");
    await field(octave, "Width (px)").fill("320");
    await field(octave, "Height (px)").fill("568");
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(dialog(octave)).toHaveCount(0);
    await expect(picker(octave)).toHaveText("Pocket phone");
    await expect(picker(octave)).toBeFocused();
    await expect.poll(() => viewport(octave)).toEqual([320, 568]);
  });

  await test.step("a second size leaves the first, and a name counts once", async () => {
    await addSize(octave, "pocket PHONE", "673", "841");
    await window.keyboard.press("Enter");
    await expect(dialog(octave).getByRole("alert")).toHaveText("Choose a different name for this size.");
    await field(octave, "Name").fill("Fold, open");
    await dialog(octave).getByRole("button", { name: "Add & apply" }).click();
    await expect.poll(() => viewport(octave)).toEqual([673, 841]);
    await picker(octave).click();
    await expect(saved(octave).locator(".saved-size")).toHaveText(["Fold, open 673 × 841", "Pocket phone 320 × 568"]);
    await expect(list(octave).locator('[aria-pressed="true"]')).toHaveText("Fold, open 673 × 841");
    await expect(list(octave).getByRole("group", { name: "iOS" }).getByRole("button")).toHaveCount(3);
    await expect(list(octave).getByRole("group", { name: "Android" }).getByRole("button")).toHaveCount(3);
    await octave.screenshot("108-saved-sizes");
    await window.keyboard.press("Escape");
  });

  await test.step("a preset and a saved size each bring their own dimensions", async () => {
    await choose(octave, /^iPhone 15/);
    await expect.poll(() => viewport(octave)).toEqual([393, 852]);
    await choose(octave, /^Pocket phone/);
    await expect.poll(() => viewport(octave)).toEqual([320, 568]);
  });

  await test.step("in a low window, the list scrolls and opens at its saved sizes", async () => {
    await resize(octave, 1500, 420);
    await picker(octave).click();
    const last = list(octave).getByRole("button", { name: "Add custom size" });
    await expect(last).not.toBeInViewport();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await window.keyboard.press("Escape");
    await picker(octave).click();
    await expect(saved(octave).locator(".saved-size").first()).toBeInViewport({ ratio: 1 });
    await window.keyboard.press("Escape");
    await resize(octave, 1500, 900);
  });

  await test.step("a narrow Studio still has every control", async () => {
    await window.evaluate(() => (globalThis as unknown as Window).octave.designs.savePaneWidth(280));
    const divider = window.getByRole("separator", { name: "Resize Design Studio" });
    for (const [width, name] of [[600, "109-600"], [440, "110-440"], [280, "111-280"]] as const) {
      const at = await box(divider);
      const pane = await box(studio(octave));
      await window.mouse.move(at.x + at.width / 2, 400);
      await window.mouse.down();
      await window.mouse.move(at.x + at.width / 2 + pane.width - width, 400, { steps: 4 });
      await window.mouse.up();
      await expect.poll(async () => Math.abs((await box(studio(octave))).width - width)).toBeLessThanOrEqual(1);
      const outer = await box(studio(octave));
      for (const control of await studio(octave).locator("header button:visible").all()) {
        const inner = await box(control);
        expect(inner.x).toBeGreaterThanOrEqual(outer.x);
        expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
      }
      // The way out stays in the upper right corner, on the line of the device.
      const [close, device] = [await box(inStudio(octave, "Close Design Studio")), await box(picker(octave))];
      expect(outer.x + outer.width - close.x - close.width).toBeLessThanOrEqual(13);
      expect(Math.abs(close.y + close.height / 2 - device.y - device.height / 2)).toBeLessThanOrEqual(2);
      expect(await studio(octave).locator("header").evaluate((header) => { const it = header as unknown as { scrollWidth: number; clientWidth: number; clientHeight: number }; return it.scrollWidth <= it.clientWidth && it.clientHeight <= 90; })).toBe(true);
      await octave.screenshot(name);
    }
  });
  await octave.quit();

  const again = await lab.open("phone-sizes");
  await resize(again, 1500, 900);
  await test.step("after a restart, another project has them too", async () => {
    await again.row("OES", "Passenger types").click();
    await again.page.evaluate(async ([discussionId]) => {
      await (globalThis as unknown as Window).octave.designs.savePaneWidth(620);
      await (globalThis as unknown as Window).octave.designs.add({ revisionId: "form", discussionId: discussionId!, title: "Form", html: "<h1>Form</h1>", source: { kind: "paste" }, place: { type: "separate" } });
    }, [(await again.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace())).discussions.find(({ title }) => title === "Passenger types")!.id]);
    await again.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
    await paneSettled(again.page);
    const wide = inStudio(again, "Phone");
    if (await wide.isVisible()) await wide.click();
    else {
      await inStudio(again, "Preview width, Auto").click();
      await studio(again).locator(".width-menu .menu").getByRole("button", { name: "Phone" }).click();
    }
    await picker(again).click();
    await expect(saved(again).locator(".saved-size")).toHaveText(["Fold, open 673 × 841", "Pocket phone 320 × 568"]);
  });

  await test.step("removing one keeps the list open and the others as they are", async () => {
    await inStudio(again, "Remove Fold, open from all projects").click();
    await expect(saved(again).locator(".saved-size")).toHaveText(["Pocket phone 320 × 568"]);
    await expect(list(again).getByRole("group", { name: "iOS" })).toBeVisible();
    await saved(again).getByRole("button", { name: /^Pocket phone/ }).click();
    await expect(picker(again)).toHaveText("Pocket phone");
  });

  await test.step("removing the size on screen leaves the preview alone", async () => {
    await picker(again).click();
    await inStudio(again, "Remove Pocket phone from all projects").click();
    await expect(saved(again)).toHaveCount(0);
    await again.page.keyboard.press("Escape");
    await expect(picker(again)).toHaveText("Pocket phone");
  });
  await again.quit();
});
