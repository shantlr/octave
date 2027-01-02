import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { delayNextComment } from "../support/comment-save.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";
import { tweakPage, tweakParts } from "../support/tweak-page.ts";
import { expectNear } from "../support/near.ts";

type Window = { octave: OctaveBridge };

const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const palette = (octave: Instance) => studio(octave).getByRole("region", { name: "Tweaks", exact: true });
const inPalette = (octave: Instance, name: string | RegExp) => palette(octave).getByRole("button", { name, exact: true });
const part = (octave: Instance, name: string) => palette(octave).getByRole("group", { name: `${name} tweaks`, exact: true });
const slider = (octave: Instance, name: string) => palette(octave).getByRole("slider", { name });
const page = (octave: Instance, label = "A1") => octave.page.frameLocator(`iframe[title="Preview of ${label}"]`);
const sections = (octave: Instance) => palette(octave).locator(".tweak-parts");
const bubbles = (octave: Instance) => octave.page.locator(".bubble");
const css = (octave: Instance, selector: string, property: string) => page(octave).locator(selector).first().evaluate((element, name) => (globalThis as any).getComputedStyle(element)[name] as string, property);
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height]);
const messages = (octave: Instance) => octave.page.evaluate((id) => (globalThis as unknown as Window).octave.getWorkspace().then(({ entries }) => entries.filter((entry) => entry.discussionId === id && entry.role === "user").map(({ text }) => text)), fixtureIds.diagnostics);

async function send(octave: Instance, text: string) {
  const count = await bubbles(octave).count();
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
  await expect(bubbles(octave)).toHaveCount(count + 1);
  await octave.finishLatest(4);
}

/** A message that the agent reads in between makes its reply longer, so this goes on until nobody works. */
async function finishAll(octave: Instance) {
  const works = () => octave.page.evaluate((id) => (globalThis as unknown as Window).octave.getWorkspace().then(({ runs, steers }) => steers.length > 0 || runs.some((run) => run.discussionId === id && run.status === "streaming")), fixtureIds.diagnostics);
  for (let step = 0; step < 20 && (await works()); step += 1) await octave.finishLatest(1);
  expect(await works()).toBe(false);
}

async function openPage(lab: Lab, name: string, initial: unknown = tweakParts, initialPage = tweakPage) {
  const octave = await lab.open(name);
  await resize(octave, 1500, 900);
  await octave.row("Octave", "Agent diagnostics").click();
  const folder = join(lab.root, "profiles", name, "projects", fixtureIds.octave, "discussions", fixtureIds.diagnostics, "workspace", "studio", "projects", "v1");
  const write = (tweaks: unknown = tweakParts, html = tweakPage) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "index.html"), html);
    writeFileSync(join(folder, "design.json"), JSON.stringify({ title: "Projects", tweaks }));
  };
  write(initial, initialPage);
  await send(octave, "Make a list of projects");
  await octave.page.locator(".reply-designs button").first().click();
  await expect(palette(octave)).toBeVisible();
  await paneSettled(octave.page);
  return { octave, write };
}

/** From each edge of the preview to the palette. */
async function gaps(octave: Instance) {
  const [inner, outer] = [(await palette(octave).boundingBox())!, (await studio(octave).locator(".preview").boundingBox())!];
  return { left: inner.x - outer.x, top: inner.y - outer.y, right: outer.x + outer.width - inner.x - inner.width, bottom: outer.y + outer.height - inner.y - inner.height };
}
const least = async (octave: Instance) => Math.min(...Object.values(await gaps(octave)));

async function drag(octave: Instance, dx: number, dy: number) {
  const { x, y } = (await palette(octave).getByText("Tweaks", { exact: true }).boundingBox())!;
  const { mouse } = octave.page;
  await mouse.move(x + 5, y + 5);
  await mouse.down();
  await mouse.move(x + 5 + dx, y + 5 + dy, { steps: 6 });
  await mouse.up();
}

test("a person mixes alternatives and sliders in a palette that stays out of the way, and nothing is sent", async ({ lab }) => {
  const { octave } = await openPage(lab, "palette");

  await test.step("all parts are there at once, each with its own controls", async () => {
    await expect(palette(octave).locator(".tweak-part")).toHaveCount(5);
    for (const { name, alternatives, sliders } of tweakParts) {
      await expect(part(octave, name).getByRole("group", { name: `${name} alternatives` }).getByRole("button")).toHaveText(alternatives.map((item) => item.name));
      await expect(slider(octave, `${name}, ${sliders[0]!.name}`)).toHaveValue(String(sliders[0]!.value));
    }
    const { right, bottom } = await gaps(octave);
    expect([right, bottom]).toEqual([6, 6]);
    await expect(studio(octave).getByText("0 of 5 parts committed")).toBeVisible();
    await octave.screenshot("tweaks-1-open");
  });

  const sent = await bubbles(octave).count();
  await test.step("both kinds of control change the page at once, across parts", async () => {
    await part(octave, "Rows").getByRole("button", { name: "Cards" }).click();
    await expect.poll(() => css(octave, ".row", "borderRadius")).toBe("12px");
    // The alternative came with a padding of its own, which can be fine-tuned.
    await expect(slider(octave, "Rows, Padding")).toHaveValue("10");
    await slider(octave, "Rows, Padding").fill("20");
    await expect.poll(() => css(octave, ".row", "paddingTop")).toBe("20px");
    await expect(part(octave, "Rows").locator("output")).toHaveText("20 px");
    await part(octave, "Header").getByRole("button", { name: "Editorial" }).click();
    await slider(octave, "Header, Title size").fill("34");
    await expect.poll(() => css(octave, "h1", "fontSize")).toBe("34px");
    expect(await css(octave, "h1", "fontFamily")).toBe("Georgia");
    expect(await css(octave, ".row", "paddingTop")).toBe("20px");
    // A script of the page hears about it.
    expect(Number(await page(octave).locator("body").getAttribute("data-changes"))).toBeGreaterThan(3);
    await expect(bubbles(octave)).toHaveCount(sent);
    await octave.screenshot("tweaks-2-mixed");
  });

  await test.step("dragging keeps the page and the adjustments, and stops at each edge", async () => {
    const frame = studio(octave).locator("iframe");
    const before = await frame.boundingBox();
    await drag(octave, -120, -90);
    const free = await gaps(octave);
    expect([free.right, free.bottom]).toEqual([126, 96]);
    for (const [dx, dy, sides] of [[-3000, -3000, ["left", "top"]], [3000, 0, ["right", "top"]], [0, 3000, ["right", "bottom"]], [-3000, 0, ["left", "bottom"]]] as const) {
      await drag(octave, dx, dy);
      const now = await gaps(octave);
      expect(sides.map((side) => now[side])).toEqual([6, 6]);
    }
    expectNear(await frame.boundingBox(), before);
    expect(await css(octave, ".row", "paddingTop")).toBe("20px");
    await expect(slider(octave, "Header, Title size")).toHaveValue("34");
    await inPalette(octave, "Move tweaks").press("ArrowUp");
    expect((await gaps(octave)).bottom).toBe(22);
    await octave.screenshot("tweaks-3-moved");
  });

  const pageScroll = () => page(octave).locator("html").evaluate((root) => root.scrollTop);
  await test.step("the sections scroll by themselves, and the header stays", async () => {
    const header = palette(octave).locator("header");
    const top = (await header.boundingBox())!.y;
    const { x, y } = (await sections(octave).boundingBox())!;
    await octave.page.mouse.move(x + 100, y + 100);
    await octave.page.mouse.wheel(0, 100);
    await expect.poll(() => sections(octave).evaluate((element) => element.scrollTop)).toBe(100);
    // Past the end, the page below stays where it is as well.
    await octave.page.mouse.wheel(0, 4000);
    await octave.page.mouse.wheel(0, 400);
    await expect.poll(() => sections(octave).evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(1);
    expect(await pageScroll()).toBe(0);
    expectNear((await header.boundingBox())!.y, top);
  });

  await test.step("it folds to its header, which can be dragged, and opens where it was", async () => {
    await sections(octave).evaluate((element) => (element.scrollTop = 90));
    await expect.poll(() => sections(octave).evaluate((element) => element.scrollTop)).toBe(90);
    const { top } = await gaps(octave);
    await inPalette(octave, "Collapse tweaks").click();
    await expect(sections(octave)).toBeHidden();
    expectNear((await gaps(octave)).top, top);
    await drag(octave, 3000, 3000);
    const folded = await gaps(octave);
    expect([folded.right, folded.bottom]).toEqual([6, 6]);
    await octave.screenshot("tweaks-4-collapsed");
    await inPalette(octave, "Expand tweaks").click();
    await expect.poll(() => sections(octave).evaluate((element) => element.scrollTop)).toBe(90);
    expect((await gaps(octave)).bottom).toBe(6);
  });

  await test.step("a click in the page works, and leaves the palette alone", async () => {
    await octave.page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
    await page(octave).getByRole("button", { name: "New project" }).click();
    await expect(page(octave).getByRole("button", { name: "Clicked" })).toBeVisible();
    await expect(sections(octave)).toBeVisible();
    expect(await sections(octave).evaluate((element) => element.scrollTop)).toBe(90);
  });

  await test.step("the original is one click away, and the edits come back", async () => {
    await inStudio(octave, "Show original").click();
    await expect.poll(() => css(octave, "h1", "fontSize")).toBe("25px");
    await expect(palette(octave)).toHaveCount(0);
    await expect(studio(octave).getByText("Viewing original")).toBeVisible();
    await inStudio(octave, "Tweak design").click();
    await expect.poll(() => css(octave, "h1", "fontSize")).toBe("34px");
    await expect(inPalette(octave, "Hide tweaks")).toBeFocused();
    await inPalette(octave, "Hide tweaks").press("Escape");
    await expect(palette(octave)).toHaveCount(0);
    await expect(inStudio(octave, "Tweak design")).toBeFocused();
    expect(await css(octave, "h1", "fontSize")).toBe("34px");
    await expect(studio(octave).locator(".tweak-actions button")).toHaveText(["Tweak design", "Show original", "Reset drafts"]);
    await octave.screenshot("tweaks-5-hidden");
    await page(octave).getByRole("button", { name: "Save template" }).click();
    await expect(page(octave).getByRole("button", { name: "Saved" })).toBeVisible();
    await inStudio(octave, "Tweak design").click();
    await slider(octave, "Header, Title size").press("Escape");
    await expect(palette(octave)).toHaveCount(0);
    await expect(octave.page.locator(".right-pane:not([data-leaving])")).toHaveCount(1);
    await inStudio(octave, "Tweak design").click();
  });

  await test.step("on the screen of a phone, the edits stay and the palette still floats over the whole preview", async () => {
    await inStudio(octave, "Phone").click();
    await expect(studio(octave).locator(".phone-body")).toBeVisible();
    await expect.poll(() => css(octave, "h1", "fontSize")).toBe("34px");
    await slider(octave, "Header, Title size").fill("30");
    await expect.poll(() => css(octave, "h1", "fontSize")).toBe("30px");
    expect(await least(octave)).toBe(6);
    await octave.screenshot("tweaks-10-phone");
    await slider(octave, "Header, Title size").fill("34");
    await inStudio(octave, "Auto").click();
    await expect(studio(octave).locator(".phone-body")).toHaveCount(0);
  });

  await test.step("a small window keeps the gap and all controls in reach", async () => {
    for (const [width, height] of [[840, 480], [1060, 700], [760, 600]] as const) {
      await resize(octave, width, height);
      await expect.poll(async () => (await palette(octave).boundingBox())!.x + (await palette(octave).boundingBox())!.width).toBeLessThan(await octave.page.evaluate<number>("innerWidth"));
      await expect.poll(() => least(octave)).toBeGreaterThanOrEqual(6);
      await slider(octave, "Names, Font size").scrollIntoViewIfNeeded();
      await expect(slider(octave, "Names, Font size")).toBeInViewport({ ratio: 1 });
      for (const action of ["Tweak design", "Show original", "Reset drafts"]) {
        await expect(inStudio(octave, action)).toBeInViewport({ ratio: 1 });
      }
      await octave.screenshot(`tweaks-6-${width}`);
    }
    await resize(octave, 1500, 900);
    // The place that the person chose counts again.
    await expect.poll(async () => { const { right, bottom } = await gaps(octave); return [right, bottom]; }).toEqual([6, 6]);
  });
  await expect(bubbles(octave)).toHaveCount(sent);
  await inStudio(octave, "Reset drafts").click();
  await expect.poll(() => css(octave, "h1", "fontSize")).toBe("25px");
  await expect(slider(octave, "Rows, Padding")).toHaveValue("15");
});

test("one part is committed and another one goes back to the agent, while the rest stays private", async ({ lab }) => {
  const { octave, write } = await openPage(lab, "commit");
  await octave.message.fill("Written before");
  await part(octave, "Rows").getByRole("button", { name: "Compact" }).click();
  await slider(octave, "Status, Text size").fill("14");
  await slider(octave, "Icons, Icon size").fill("40");

  await test.step("a commit goes out in one click and shows in its place", async () => {
    const count = await bubbles(octave).count();
    await inPalette(octave, "Commit Rows and send").click();
    await expect(part(octave, "Rows").getByRole("status")).toHaveText(" Committed");
    await expect(part(octave, "Rows")).toContainText("Compact · 6 px padding");
    await expect(part(octave, "Rows").getByRole("button")).toHaveCount(0);
    await expect(part(octave, "Rows").getByRole("slider")).toHaveCount(0);
    await expect(part(octave, "Rows")).toBeFocused();
    await expect(octave.page.locator("dialog[open]")).toHaveCount(0);
    await expect(studio(octave).getByText("1 of 5 parts committed")).toBeVisible();
    await expect(bubbles(octave)).toHaveCount(count + 1);
    await expect(bubbles(octave).last()).toContainText("Commit Rows");
    await expect(bubbles(octave).last()).toContainText("Compact · Padding: 6px");
    const text = (await messages(octave)).at(-1)!;
    expect(text).toBe('Selected in the Studio: mockup A1 “Projects” (./studio/projects/v1/index.html)\n\n---\n\nCommit “Rows” (rows). These settings are final for this version:\n\n- Compact (data-tweak-rows="compact")\n- Padding: 6px (--padding)');
    // What else is being tried and what is written stay with the person.
    expect(text).not.toMatch(/14px|40px/);
    await expect(octave.message).toHaveValue("Written before");
    await octave.screenshot("tweaks-7-committed");
  });

  await test.step("the agent works, and the next part reaches it as well", async () => {
    await slider(octave, "Status, Text size").fill("15");
    await inPalette(octave, "Rethink Status").click();
    await expect(inPalette(octave, "Rethink sent")).toBeVisible();
    await expect.poll(async () => (await octave.page.evaluate((id) => (globalThis as unknown as Window).octave.getWorkspace().then(({ steers, entries }) => [...steers, ...entries].filter((item) => item.discussionId === id).map(({ text }) => text)), fixtureIds.diagnostics)).filter((text) => text.includes("Rethink “Status”"))).toHaveLength(1);
    await octave.screenshot("tweaks-8-rethink");
    // Only now a fade would have ended.
    await expect(inPalette(octave, "Rethink sent")).toHaveCSS("opacity", "1");
    // It stays editable, and another attempt can be sent.
    await part(octave, "Status").getByRole("button", { name: "Dots" }).click();
    await expect(inPalette(octave, "Rethink Status")).toBeVisible();
    await expect(slider(octave, "Status, Text size")).toHaveValue("15");
  });

  await test.step("resetting leaves what is committed", async () => {
    await inStudio(octave, "Reset drafts").click();
    await expect(slider(octave, "Icons, Icon size")).toHaveValue("32");
    await expect(slider(octave, "Status, Text size")).toHaveValue("11");
    await expect.poll(() => css(octave, ".icon", "width")).toBe("32px");
    expect(await css(octave, ".row", "paddingTop")).toBe("6px");
  });

  await finishAll(octave);
  await test.step("what the person tries outlives a page that the agent changed", async () => {
    await slider(octave, "Icons, Icon size").fill("38");
    await octave.message.fill("");
    write(tweakParts, tweakPage.replace(">Projects</h1>", ">All projects</h1>"));
    await send(octave, "Go on");
    await expect(page(octave).getByRole("heading", { name: "All projects" })).toBeVisible();
    await expect.poll(() => css(octave, ".icon", "width")).toBe("38px");
    expect(await css(octave, ".row", "paddingTop")).toBe("6px");
    await expect(part(octave, "Rows").getByRole("status")).toHaveText(" Committed");
  });

  await test.step("a restart keeps the commit, and a wrong description takes only the palette away", async () => {
    await octave.quit();
    const again = await lab.open("commit");
    await again.row("Octave", "Agent diagnostics").click();
    await again.page.locator(".reply-designs button").first().click();
    await expect(part(again, "Rows").getByRole("status")).toHaveText(" Committed");
    await expect.poll(() => css(again, ".row", "paddingTop")).toBe("6px");
    write([{ id: "rows" }]);
    await send(again, "Go on");
    await expect(studio(again).getByRole("alert")).toContainText("projects/v1 (tweaks)");
    await expect(palette(again)).toHaveCount(0);
    await expect(inStudio(again, "Tweak design")).toHaveCount(0);
    await expect(page(again).getByRole("heading", { name: "Projects" })).toBeVisible();
  });
});

test("a commit that does not arrive says so in its part, and can be sent again", async ({ lab }) => {
  const { octave } = await openPage(lab, "failed-commit");
  await slider(octave, "Names, Font size").fill("17");
  const fail = await delayNextComment(octave, "message.submit");
  await inPalette(octave, "Commit Names and send").click();
  // Meanwhile, what goes out cannot change.
  await expect(slider(octave, "Names, Font size")).toBeDisabled();
  await expect(slider(octave, "Icons, Icon size")).toBeEnabled();
  await fail();
  await expect(part(octave, "Names").getByRole("alert")).toHaveText("Not sent. Try again.");
  await expect(part(octave, "Names").getByRole("alert")).toBeInViewport({ ratio: 1 });
  await octave.screenshot("tweaks-9-failed");
  await expect(slider(octave, "Names, Font size")).toHaveValue("17");
  await inPalette(octave, "Commit Names and send").click();
  await expect(part(octave, "Names")).toContainText("Medium · 17 px font size");
  expect((await messages(octave)).filter((text) => text.includes("Commit “Names”"))).toHaveLength(1);
});

test("individual resets and looking through the palette keep the other edits private", async ({ lab }) => {
  const rows = { ...tweakParts[1]!, sliders: [...tweakParts[1]!.sliders, { name: "Radius", variable: "--corner", scale: [4, 8, 12, 16, 24], value: 12, unit: "px" }] };
  const { octave } = await openPage(lab, "sizes", [rows, ...tweakParts.slice(2)], tweakPage.replace("border-radius: 12px", "border-radius: var(--corner, 12px)"));
  const before = await messages(octave);
  const panel = palette(octave);
  const sizes = panel.locator(".tweak-scale button");
  await expect(sizes).toHaveText(["4 px", "8 px", "12 px", "16 px", "24 px"]);
  await inPalette(octave, "Cards").click();
  await sizes.first().click();
  await expect.poll(() => css(octave, ".row", "borderTopLeftRadius")).toBe("4px");
  await sizes.last().press("Space");
  await expect.poll(() => css(octave, ".row", "borderTopLeftRadius")).toBe("24px");
  await inPalette(octave, "Reset Rows, Padding").click();
  await expect.poll(() => css(octave, ".row", "paddingTop")).toBe("15px");
  await expect(sizes.last()).toHaveAttribute("aria-pressed", "true");
  await slider(octave, "Rows, Padding").fill("20");
  await inPalette(octave, "Reset Rows alternative").click();
  await expect(inPalette(octave, "Roomy")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => css(octave, ".row", "paddingTop")).toBe("20px");
  await octave.page.screenshot({ path: "test-reports/screenshots/tweaks-sizes.png" });
  await octave.page.mouse.move(1, 1);
  const strength = () => panel.evaluate((element) => Number((globalThis as any).getComputedStyle(element).opacity));
  await expect.poll(strength).toBeLessThan(0.5);
  await octave.page.screenshot({ path: "test-reports/screenshots/tweaks-faded.png" });
  await panel.hover();
  await expect(panel).toHaveCSS("opacity", "1");
  await octave.page.mouse.move(1, 1);
  await expect.poll(strength).toBeLessThan(0.5);
  await octave.page.keyboard.press("Tab");
  await expect(panel).toHaveCSS("opacity", "1");
  await inPalette(octave, "Reset Rows, Radius").click();
  await expect(sizes.nth(2)).toHaveAttribute("aria-pressed", "true");
  expect(await messages(octave)).toEqual(before);
});

test("every name of an option can be read, side by side or in rows of their own", async ({ lab }) => {
  const named = (id: string, name: string, names: string[], selected = 0) => ({ id, name, alternatives: names.map((item, index) => ({ id: `${id}-${index}`, name: item })), selected: `${id}-${selected}`, sliders: [] as unknown[] });
  const { octave } = await openPage(lab, "names", [
    { ...named("otter", "Otter", ["72 px"]), sliders: [{ name: "Width", variable: "--otter", min: 40, max: 90, value: 72, unit: "px" }] },
    named("recording", "Recording", ["48 px · original", "48 px · brighter outline", "48 px · brighter fill"], 1),
    named("sidebar", "Sidebar", ["Narrow", "Default", "Wide"], 1),
    { ...named("spacing", "Spacing between neighbouring columns", ["Uninterruptedlynamedwithoutasinglespaces", "Airy"], 1), sliders: [{ name: "Page width", variable: "--wide", scale: [960, 1080, 1200, 1320, 1440], value: 1200, unit: "px" }] },
  ]);
  const panel = palette(octave);
  const options = (name: string) => part(octave, name).getByRole("group", { name: `${name} alternatives` });
  const widths = part(octave, "Spacing between neighbouring columns").getByRole("group", { name: /Page width$/ });
  /** How many rows there are. Fails when a name does not fit into its button. */
  const rows = (group: ReturnType<typeof options>) => group.locator("button:not(.tweak-reset)").evaluateAll((buttons) => {
    for (const button of buttons as any[]) if (button.scrollWidth > button.clientWidth || button.scrollHeight > button.clientHeight) throw new Error(`Cut off: ${button.textContent}`);
    return new Set(buttons.map((button: any) => button.offsetTop)).size;
  });
  const style = (name: "width" | "fontSize", value: string) => panel.evaluate((element: any, [name, value]) => {
    for (const target of name === "width" ? [element] : element.querySelectorAll(".tweak-alternatives")) target.style[name!] = value;
  }, [name, value]);
  const shot = async (name: string) => {
    await panel.hover({ position: { x: 60, y: 20 } });
    await panel.screenshot({ path: `test-reports/screenshots/tweaks-names-${name}.png`, animations: "disabled" });
  };

  await inPalette(octave, "Commit Otter and send").click();
  await expect(part(octave, "Otter").getByRole("status")).toHaveText(" Committed");

  await test.step("only the groups with a long name have rows", async () => {
    await expect.poll(() => rows(options("Recording"))).toBe(3);
    expect(await rows(options("Sidebar"))).toBe(1);
    expect(await rows(options("Spacing between neighbouring columns"))).toBe(2);
    await options("Recording").getByRole("button", { name: "48 px · original" }).click();
    await shot("1-open");
    await sections(octave).evaluate((element) => (element.scrollTop = element.scrollHeight));
    await shot("2-long-names");
    expect(await rows(widths)).toBe(5);
  });

  const fill = options("Recording").getByRole("button", { name: "48 px · brighter fill" });
  const reset = inPalette(octave, "Reset Recording alternative");
  await test.step("another width changes the layout and keeps the choice, the keyboard and the scroll position", async () => {
    await fill.press("Space");
    await expect(fill).toHaveAttribute("aria-pressed", "true");
    await style("width", "560px");
    await expect.poll(() => rows(options("Recording"))).toBe(1);
    expect(await rows(widths)).toBe(1);
    await expect(fill).toBeFocused();
    await shot("3-wide");
    await style("width", "250px");
    await expect.poll(() => rows(options("Recording"))).toBe(3);
    expect(await rows(options("Sidebar"))).toBe(1);
    // Now even the short names have no room beside each other.
    await style("width", "180px");
    await expect.poll(() => rows(options("Sidebar"))).toBe(3);
    expect(await rows(options("Recording"))).toBe(3);
    await rows(options("Spacing between neighbouring columns"));
    await expect(fill).toBeFocused();
    await expect(fill).toHaveAttribute("aria-pressed", "true");
    await reset.scrollIntoViewIfNeeded();
    await expect(reset).toBeInViewport({ ratio: 1 });
    await shot("4-narrow");
    // At the end of the list, measuring must not pull it up.
    const end = await sections(octave).evaluate((element) => (element.scrollTop = element.scrollHeight, element.scrollTop));
    await style("width", "179px");
    await octave.page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    expectNear(await sections(octave).evaluate((element) => element.scrollTop), end);
    await style("width", "");
  });

  await test.step("the names stay together exactly as long as they fit", async () => {
    /** The layout at each width, from the widest on. */
    const sweep = async (widths: number[]) => {
      const found: number[] = [];
      for (const width of widths) {
        await style("width", `${width}px`);
        await octave.page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
        found.push(await rows(options("Recording")));
      }
      return found;
    };
    const steps = Array.from({ length: 23 }, (_, index) => 560 - index * 10);
    const down = await sweep(steps);
    expect(new Set(down)).toEqual(new Set([1, 3]));
    expect(down).toEqual([...down].sort());
    expect((await sweep([...steps].reverse())).reverse()).toEqual(down);
    await style("width", "");
  });

  await test.step("larger text gets rows in the same palette, and smaller text gives them back", async () => {
    await style("fontSize", "24px");
    await expect.poll(() => rows(options("Sidebar"))).toBe(3);
    expect(await rows(options("Recording"))).toBe(3);
    await reset.scrollIntoViewIfNeeded();
    await expect(reset).toBeInViewport({ ratio: 1 });
    await shot("5-large-text");
    await style("fontSize", "");
    await expect.poll(() => rows(options("Sidebar"))).toBe(1);
  });

  await test.step("folding and a reset keep the layout", async () => {
    await inPalette(octave, "Collapse tweaks").click();
    await inPalette(octave, "Expand tweaks").click();
    expect(await rows(options("Recording"))).toBe(3);
    await reset.click();
    await expect(options("Recording").getByRole("button", { name: "48 px · brighter outline" })).toHaveAttribute("aria-pressed", "true");
    await expect(reset).toBeDisabled();
    await sections(octave).evaluate((element) => (element.scrollTop = 0));
    await shot("6-reset");
  });
});
