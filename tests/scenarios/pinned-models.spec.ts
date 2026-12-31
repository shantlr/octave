import { channels, type AgentCatalog, type ModelRef, type OctaveBridge } from "@octave/contracts";
import type { Locator, Page } from "@playwright/test";
import { join } from "node:path";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { expect, test, type Instance } from "../support/lab.ts";
import { openHandoff } from "../support/handoff.ts";
import { field, modelPicker } from "../support/select.ts";

const long = "Default with extended thinking (recommended)";
const levels = [{ id: "low", name: "Low" }, { id: "high", name: "High" }];
const agent = (id: string, name: string, models: string[], isAvailable = true): AgentCatalog["backends"][number] => ({
  id, name, kind: "sample", availability: isAvailable ? { status: "available" } : { status: "unavailable", reason: "not-installed" },
  models: models.map((model) => ({ id: model, name: model, thinkingLevels: levels })), thinkingLevels: levels,
  defaults: { modelId: models.at(-1)!, thinkingId: null },
});
/** The default of the sample profile is the agent "sample" without a model, so it uses the last one here. */
const catalog: AgentCatalog = { backends: [agent("sample", "Sample agent", ["Mini", long, "Middle", "Standard"]), agent("away", "Sample away", ["Distant"], false)] };
const mini = { backendId: "sample", modelId: "Mini" };
const wide = { backendId: "sample", modelId: long };
const middle = { backendId: "sample", modelId: "Middle" };
const standard = { backendId: "sample", modelId: "Standard" };
const distant = { backendId: "away", modelId: "Distant" };
const shortcut = "ControlOrMeta+Shift+m";
const strip = (page: Page) => page.locator("dialog[open] .pinned-strip");

/** Tells the window about made-up models and pins, as the core would. An event of the core can take its number, so it is sent until it arrives. */
async function offer(octave: Instance, label: string, pins: ModelRef[], models = catalog) {
  const { page } = octave;
  await expect(async () => {
    const { sequence } = await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace());
    const last = Number(await page.evaluate(() => (globalThis as any).lastFake ?? 0));
    const next = Math.max(sequence, last);
    await page.evaluate((value) => { (globalThis as any).lastFake = value; }, next + 2);
    await octave.app.evaluate(({ BrowserWindow }, { channel, events }) => {
      for (const event of events) BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.webContents.send(channel, event);
    }, { channel: channels.workspaceEvent, events: [
      { type: "catalog.changed", catalog: models, sequence: next + 1 },
      { type: "pinned-models.changed", pinnedModels: pins, sequence: next + 2 },
    ] });
    // Pins of an agent that is not ready are left out.
    const ready = pins.filter(({ backendId }) => models.backends.find(({ id }) => id === backendId)?.availability.status === "available");
    await expect(strip(page).locator("span")).toHaveText(ready.map(({ modelId }) => modelId), { timeout: 500 });
    await expect(field(page, label)).toBeEnabled({ timeout: 500 });
  }).toPass();
}

interface Shown { at: number; shown: boolean; chosen: string }
/** Writes down each change of the strip with its time, so a slow computer cannot miss one. */
const watch = (page: Page) => strip(page).evaluate((element: any) => {
  const view = globalThis as any;
  view.shown = [];
  view.presses = [];
  view.typed = [];
  const note = () => view.shown.push({ at: view.performance.now(), shown: element.classList.contains("shown"), chosen: element.querySelector(".chosen")?.textContent ?? "" });
  new view.MutationObserver(note).observe(element, { subtree: true, attributes: true, childList: true });
  view.addEventListener("keydown", (event: any) => event.key.toLowerCase() === "m" && event.shiftKey && view.presses.push(view.performance.now()), true);
  view.addEventListener("input", () => view.typed.push(view.performance.now()), true);
});
const seen = (page: Page) => page.evaluate(() => {
  const { shown, presses, typed } = globalThis as any;
  return { shown, presses, typed } as { shown: Shown[]; presses: number[]; typed: number[] };
});

/** Where things are in each frame after one press of the shortcut. */
const frames = (page: Page, label: string) => field(page, label).evaluate(async (button: any) => {
  const view = globalThis as any;
  const dialog = button.closest("dialog");
  const footer = button.closest("footer");
  const read = () => ({
    name: button.querySelector("span").getBoundingClientRect().width,
    next: footer.querySelectorAll(".select")[1].getBoundingClientRect().left,
    dialog: dialog.getBoundingClientRect().height,
    footer: footer.getBoundingClientRect().height,
    primary: footer.querySelector(".primary").getBoundingClientRect().right,
  });
  const all = [read()];
  const isMac = view.navigator.platform.startsWith("Mac");
  view.document.activeElement.dispatchEvent(new view.KeyboardEvent("keydown", { key: "m", shiftKey: true, metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true }));
  const start = view.performance.now();
  // At least some frames, also when the computer is busy.
  while (view.performance.now() - start < 350 || all.length < 8) {
    await new Promise((next) => view.requestAnimationFrame(next));
    all.push(read());
  }
  return all;
});
const distinct = (values: number[]) => new Set(values.map((value) => Math.round(value * 10))).size;

async function expectSteady(page: Page, label: string) {
  const all = await frames(page, label);
  for (const key of ["dialog", "footer", "primary"] as const) expect(distinct(all.map((frame) => frame[key])), key).toBe(1);
  return all;
}

/** Waits until the dialog has reached its size. */
const settle = (page: Page) => page.locator("dialog[open]").evaluate((element) => Promise.all((element as any).getAnimations().map((one: any) => one.finished)));

test("the shortcut goes through the pinned models of a new discussion while the message keeps the cursor", async ({ lab }) => {
  const octave = await lab.open("pinned-cycle");
  const { page } = octave;
  await page.keyboard.press("ControlOrMeta+n");
  const prompt = page.getByLabel("First message");
  const model = field(page, "Model");
  const list = modelPicker(page, "Model");
  const name = model.locator("span");
  await prompt.fill("Compare the two drafts.");
  await settle(page);

  await test.step("in the order of the pins, past the one that is away, and from the last to the first", async () => {
    await offer(octave, "Model", [mini, distant, wide, middle]);
    await expect(name).toHaveText("Standard");
    await watch(page);
    await prompt.evaluate((element: any) => element.setSelectionRange(7, 7));
    for (const [index, expected] of ["Mini", long, "Middle", "Mini"].entries()) {
      await page.keyboard.press(shortcut);
      await expect(name).toHaveText(expected);
      await expect(list).toBeHidden();
      await expect(prompt).toBeFocused();
      await octave.screenshot(`pinned-cycle-${index + 1}`);
    }
    await expect.poll(async () => (await seen(page)).shown.at(-1)?.shown).toBe(false);
    const { shown, presses } = await seen(page);
    expect([...new Set(shown.filter((one) => one.shown).map(({ chosen }) => chosen))]).toEqual(["Mini", long, "Middle"]);
    expect(shown.at(-1)!.at - presses.at(-1)!).toBeGreaterThanOrEqual(895);
    await page.keyboard.type("X");
    await expect(prompt).toHaveValue("CompareX the two drafts.");
  });

  await test.step("another press keeps the strip up, and its time starts again", async () => {
    await strip(page).evaluate(async (element: any) => {
      const view = globalThis as any;
      view.shown.length = view.presses.length = 0;
      const isMac = view.navigator.platform.startsWith("Mac");
      const press = () => view.document.activeElement.dispatchEvent(new view.KeyboardEvent("keydown", { key: "m", shiftKey: true, metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true }));
      press();
      await new Promise((next) => setTimeout(next, 600));
      press();
      while (element.classList.contains("shown")) await new Promise((next) => view.requestAnimationFrame(next));
    });
    const { shown, presses } = await seen(page);
    expect(shown.filter((one) => !one.shown)).toHaveLength(1);
    expect(shown.at(-1)!.at - presses[1]!).toBeGreaterThanOrEqual(895);
    await expect(strip(page)).toBeHidden();
  });

  await test.step("typing sends the strip away at once", async () => {
    await page.evaluate(() => { const view = globalThis as any; view.shown.length = view.presses.length = view.typed.length = 0; });
    await strip(page).evaluate((element: any) => {
      const view = globalThis as any;
      const isMac = view.navigator.platform.startsWith("Mac");
      view.document.activeElement.dispatchEvent(new view.KeyboardEvent("keydown", { key: "m", shiftKey: true, metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true }));
      return new Promise<void>((next) => view.requestAnimationFrame(() => {
        view.document.execCommand("insertText", false, "Y");
        view.requestAnimationFrame(() => next(element));
      })).then(() => {});
    });
    await expect(strip(page)).toBeHidden();
    const { shown, typed } = await seen(page);
    expect(shown.at(-1)).toMatchObject({ shown: false });
    expect(shown.at(-1)!.at - typed[0]!).toBeLessThan(400);
    await expect(prompt).toHaveValue("CompareXY the two drafts.");
  });

  await test.step("the name glides, and nothing else changes its size", async () => {
    // From the middle one to the short one, to the long one, and back to the middle one.
    await page.evaluate(() => (globalThis as any).document.fonts.ready);
    const texts: string[] = [];
    for (let press = 0; press < 3; press += 1) {
      const all = await expectSteady(page, "Model");
      texts.push((await name.textContent())!);
      expect(distinct(all.map(({ name }) => name))).toBeGreaterThan(3);
      expect(distinct(all.map(({ next }) => next))).toBeGreaterThan(3);
    }
    expect(texts.toSorted()).toEqual([long, "Middle", "Mini"].toSorted());
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (let press = 0; press < 3; press += 1) {
      const all = await expectSteady(page, "Model");
      expect(distinct(all.slice(1).map(({ name }) => name))).toBe(1);
    }
    await page.emulateMedia({ reducedMotion: null });
  });

  await test.step("a click still opens the whole list, where the shortcut closes it and keeps the model", async () => {
    const before = await name.textContent();
    await model.click();
    await expect(list.getByRole("button", { name: /^Project default/ })).toBeVisible();
    await expect(list.getByText("All models")).toBeVisible();
    await expect(strip(page)).toBeHidden();
    await octave.screenshot("pinned-cycle-list");
    await page.keyboard.press(shortcut);
    await expect(list).toBeHidden();
    await expect(name).toHaveText(before!);
    await expect(strip(page)).toBeHidden();
  });

  await test.step("from the thinking levels, the shortcut closes them and goes on", async () => {
    await prompt.focus();
    await page.keyboard.press("ControlOrMeta+Shift+l");
    const thinking = page.getByRole("listbox", { name: "Thinking level", exact: true });
    await expect(thinking).toBeVisible();
    const before = await name.textContent();
    await page.keyboard.press(shortcut);
    await expect(thinking).toBeHidden();
    await expect(name).not.toHaveText(before!);
    await expect(prompt).toBeFocused();
  });
  await octave.quit();
});

test("the project default, a single pin and no pin each do something sensible", async ({ lab }) => {
  const octave = await lab.open("pinned-edges");
  const { page } = octave;
  const prompt = page.getByLabel("First message");
  const list = modelPicker(page, "Model");
  const name = field(page, "Model").locator("span");
  const reopen = async (pins: ModelRef[]) => {
    if (await page.locator("dialog[open]").count()) await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+n");
    await expect(prompt).toBeFocused();
    await offer(octave, "Model", pins);
    await expect(name).toHaveText("Standard");
  };

  await test.step("a pinned default is where the first press starts from", async () => {
    await reopen([mini, standard, middle]);
    await page.keyboard.press(shortcut);
    await expect(name).toHaveText("Middle");
  });

  await test.step("the only usable pin is chosen once, and stays", async () => {
    await reopen([distant, mini]);
    for (let press = 0; press < 3; press += 1) {
      await page.keyboard.press(shortcut);
      await expect(name).toHaveText("Mini");
      await expect(list).toBeHidden();
    }
    await octave.screenshot("pinned-one");
  });

  for (const [what, pins] of [["nothing pinned", []], ["only a model that is away", [distant]]] as const) {
    await test.step(`with ${what}, the shortcut opens the list and closes it again`, async () => {
      await reopen([...pins]);
      await page.keyboard.press(shortcut);
      await expect(list).toBeVisible();
      await expect(name).toHaveText("Standard");
      await page.keyboard.press(shortcut);
      await expect(list).toBeHidden();
      await expect(name).toHaveText("Standard");
    });
  }
  await octave.quit();
});

test("a long name leaves the footer as high as a short one, also in a narrow dialog and with a branch", async ({ lab }) => {
  const root = createRepository(join(lab.root, "meadow"), { "README.md": "# Meadow\n" });
  const octave = await lab.open("pinned-narrow");
  const { page } = octave;
  await octave.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, root);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press("ControlOrMeta+n");
  await page.keyboard.press("ControlOrMeta+i");
  const goal = page.getByLabel("Implementation goal");
  await goal.fill("Tidy up the footer.");
  await page.getByRole("button", { name: "Choose repository…", exact: true }).click();
  await expect(field(page, "Starting branch")).toHaveText("main");
  await settle(page);
  await offer(octave, "Model", [mini, wide]);
  const projects = page.getByRole("separator", { name: "Project sidebar width" });
  const footer = page.locator("dialog footer");

  /** Switches to the short and to the long name in one size. */
  const expectOneHeight = async (name: string, width: number, input: Locator, key: "End" | "Enter") => {
    await page.setViewportSize({ width, height: 640 });
    // The widest list of projects leaves the least room, and Enter brings back the usual one.
    if (width > 710) await projects.press(key);
    await input.focus();
    for (let press = 0; press < 2; press += 1) {
      await expectSteady(page, "Model");
      await expect(strip(page)).toBeInViewport({ ratio: 1 });
      await octave.screenshot(`${name}-${width}-${key}-${press + 1}`);
      // Nothing sticks out at the side.
      const inside = await footer.evaluate((element: any) => [...element.querySelectorAll("button")].every((one: any) => one.getBoundingClientRect().right <= element.getBoundingClientRect().right));
      expect(inside).toBe(true);
      expect((await field(page, "Model").boundingBox())!.width).toBeGreaterThan(50);
    }
  };
  const lines = () => footer.locator(":scope > button").evaluateAll((all) => {
    const middles = all.map((one: any) => { const { top, height } = one.getBoundingClientRect(); return top + height / 2; });
    return Math.max(...middles) - Math.min(...middles) > 2 ? 2 : 1;
  });
  const sizes = [[1280, "Enter"], [1280, "End"], [760, "End"], [507, "End"]] as const;

  for (const [width, key] of sizes) {
    await expectOneHeight("pinned-branch", width, goal, key);
    // The last button gets a line of its own once the dialog is narrow, in both modes.
    expect(await lines()).toBe(width === 1280 ? 1 : 2);
    // The long name leaves the branch readable.
    expect(await field(page, "Starting branch").locator("span").evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  }
  await page.keyboard.press("ControlOrMeta+i");
  for (const [width, key] of sizes) {
    await expectOneHeight("pinned-narrow", width, page.getByLabel("First message"), key);
    expect(await lines()).toBe(width === 1280 ? 1 : 2);
  }
  await octave.quit();
});

test("the handoff goes through the same pins", async ({ lab }) => {
  const octave = await lab.open("pinned-handoff");
  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await openHandoff(page);
  await expect(page.getByRole("dialog", { name: "Handoff" })).toBeVisible();
  await settle(page);
  const label = "Implementation model";
  const name = field(page, label).locator("span");
  const list = modelPicker(page, label);
  await offer(octave, label, [mini, distant, wide]);
  await expect(name).toHaveText("Standard");
  await watch(page);

  for (const [index, expected] of ["Mini", long, "Mini"].entries()) {
    await page.keyboard.press(shortcut);
    await expect(name).toHaveText(expected);
    await expect(list).toBeHidden();
    await octave.screenshot(`pinned-handoff-${index + 1}`);
  }
  await expect.poll(async () => (await seen(page)).shown.at(-1)?.shown).toBe(false);
  const { shown, presses } = await seen(page);
  expect(shown.at(-1)!.at - presses.at(-1)!).toBeGreaterThanOrEqual(895);
  for (let press = 0; press < 2; press += 1) {
    const all = await expectSteady(page, label);
    expect(distinct(all.map((frame) => frame.name))).toBeGreaterThan(3);
  }

  await field(page, label).click();
  await expect(list.getByText("All models")).toBeVisible();
  const before = await name.textContent();
  await page.keyboard.press(shortcut);
  await expect(list).toBeHidden();
  await expect(name).toHaveText(before!);

  // A press while the thinking levels are open closes them.
  await field(page, "Thinking").click();
  await page.keyboard.press(shortcut);
  await expect(page.getByRole("listbox", { name: "Thinking", exact: true })).toBeHidden();
  await expect(name).not.toHaveText(before!);

  await offer(octave, label, []);
  const kept = await name.textContent();
  await page.keyboard.press(shortcut);
  await expect(list).toBeVisible();
  await page.keyboard.press(shortcut);
  await expect(list).toBeHidden();
  await expect(name).toHaveText(kept!);
  await octave.quit();
});
