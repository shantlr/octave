import { rmSync } from "node:fs";
import { join } from "node:path";
import type { OctaveBridge } from "@octave/contracts";
import { delayNextComment } from "../support/comment-save.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { changedPages, firstPages, plannedScreens, studioFolder, writeMap, type MapPage } from "../support/map-pages.ts";
import { clickInPage } from "../support/studio.ts";
import { paneSettled } from "../support/right-pane.ts";

type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const map = (octave: Instance) => studio(octave).getByRole("region", { name: "Map of the feature" });
const node = (octave: Instance, name: string) => map(octave).getByRole("group", { name, exact: true });
const panel = (octave: Instance) => studio(octave).getByRole("region", { name: "Review", exact: true });
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height]);

/** One reply that wrote these files. */
async function reply(octave: Instance, folder: string, pages: readonly MapPage[], planned?: readonly object[], words = "Design it") {
  const { length } = (await workspace(octave)).runs;
  writeMap(folder, pages, planned);
  await octave.message.fill(words);
  await octave.message.press("ControlOrMeta+Enter");
  await expect.poll(async () => (await workspace(octave)).runs.length).toBe(length + 1);
  await octave.finishLatest(4);
  await expect.poll(async () => (await workspace(octave)).runs.filter(({ status }) => status === "streaming").length).toBeLessThanOrEqual(1);
}

async function openMap(lab: Lab, profile: string, { pane = 720, window = [1500, 950] as [number, number] } = {}) {
  const octave = await lab.open(profile);
  await resize(octave, ...window);
  await octave.page.evaluate((width) => (globalThis as unknown as Window).octave.designs.savePaneWidth(width), pane);
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(octave.page.getByRole("heading", { name: "Agent diagnostics", level: 1 })).toBeVisible();
  const folder = studioFolder(lab.root, profile);
  await reply(octave, folder, firstPages);
  await expect.poll(async () => (await workspace(octave)).designs.revisions.length).toBe(firstPages.length);
  if (!(await studio(octave).count())) await octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await expect(map(octave)).toBeVisible();
  await paneSettled(octave.page);
  return { octave, folder };
}

/** The person has seen everything there is. */
async function reviewAll(octave: Instance) {
  await octave.page.evaluate(async () => {
    const { octave } = globalThis as unknown as Window;
    const { designs } = await octave.getWorkspace();
    await octave.designs.review(designs.revisions.map(({ id, studio }) => ({ revisionId: id, digest: studio?.digest ?? null })));
  });
  await expect(inStudio(octave, "Nothing new")).toBeVisible();
}

async function still(octave: Instance) {
  await octave.page.waitForTimeout(900);
}

const place = (octave: Instance, title: string) => studio(octave).locator(`iframe[title="${title}"]`);
const pictureIsSeen = (octave: Instance, name: string) => expect.poll(() => node(octave, name).locator("img.picture").first().evaluate((image: any) => image.naturalWidth > 0)).toBe(true);
const zoom = async (octave: Instance) => Number((await studio(octave).locator(".map-zoom output").textContent())!.replace("%", ""));
/** Where the map stands, so that nothing moved can be told from everything moved. */
const camera = (octave: Instance) => map(octave).locator(".world").evaluate((world) => (world as unknown as { style: { transform: string } }).style.transform);
const news = async (octave: Instance) => {
  const { designs } = await workspace(octave);
  return designs.revisions.filter(({ id, studio }) => !designs.reviewed?.some(({ revisionId, digest }) => revisionId === id && digest === (studio?.digest ?? null))).map(({ title }) => title).toSorted();
};
/** What the agent got last. */
const lastMessage = async (octave: Instance) => (await workspace(octave)).entries.findLast(({ role }) => role === "user")!.text;

async function withChanges(lab: Lab, profile: string, options?: Parameters<typeof openMap>[2]) {
  const { octave, folder } = await openMap(lab, profile, options);
  await reviewAll(octave);
  await reply(octave, folder, changedPages, plannedScreens, "Change the schedule");
  await expect(inStudio(octave, "Show me what changed · 4 screens")).toBeVisible();
  // Its pictures decide what is listed.
  for (const name of ["Octies", "Template", "Project setup"]) await pictureIsSeen(octave, name);
  return { octave, folder };
}

test("the map shows every screen once in its flows, also those without a page", async ({ lab }) => {
  const { octave } = await withChanges(lab, "map");
  await inStudio(octave, "Fit all").click();
  await still(octave);
  for (const name of ["Octies", "Template", "Project setup", "First run", "Report", "Paused Octie", "Notification"]) await expect(node(octave, name)).toHaveCount(1);
  await expect(map(octave).getByRole("article", { name: "Paused Octie, not designed yet" })).toBeVisible();
  await expect(node(octave, "Paused Octie").getByRole("button", { name: /in focused mode$/ })).toHaveCount(0);
  await expect(node(octave, "Template").getByRole("button", { name: "Open Template in focused mode" })).toBeVisible();
  await expect(map(octave).locator(".version[data-aside]")).toHaveCount(0);

  await test.step("a flow name dims the others in place, and a second click shows all", async () => {
    const lane = map(octave).getByRole("button", { name: "Watch a run", exact: true });
    await lane.click();
    await expect(lane).toHaveAttribute("aria-pressed", "true");
    await expect(node(octave, "Template")).toHaveAttribute("data-off", "true");
    for (const name of ["Octies", "First run", "Report"]) await expect(node(octave, name)).not.toHaveAttribute("data-off");
    await still(octave);
    await octave.screenshot("map-2-flow");
    await lane.click();
    await expect(node(octave, "Template")).not.toHaveAttribute("data-off");
  });

  await test.step("in a narrow pane, every button stays inside and the way out keeps its corner", async () => {
    for (const width of [640, 460, 380]) {
      await octave.page.evaluate((width) => (globalThis as unknown as Window).octave.designs.savePaneWidth(width), width);
      await octave.page.reload();
      await octave.row("Octave", "Agent diagnostics").click();
      if (!(await studio(octave).count())) await octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
      await paneSettled(octave.page);
      for (const isClose of [false, true]) {
        if (isClose) await node(octave, "Octies").getByRole("button", { name: "Octies", exact: true }).click();
        await still(octave);
        const pane = (await studio(octave).boundingBox())!;
        for (const button of await studio(octave).locator(".map-header > :is(button, div)").filter({ visible: true }).all()) {
          const box = (await button.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
        }
        const out = (await inStudio(octave, "Close Design Studio").boundingBox())!;
        expect(out.y).toBeLessThan(pane.y + 20);
        expect(out.x + out.width).toBeGreaterThan(pane.x + pane.width - 25);
        await octave.screenshot(`map-n-${width}-${isClose}`);
      }
    }
  });

  await test.step("names never lie on a screen or on each other, however far away", async () => {
    for (const factor of [0, 1, 1, 1, 1, 1, 1, 1, 1]) {
      if (factor) await inStudio(octave, "Zoom in").click();
      await octave.page.waitForTimeout(60);
      const boxes = await map(octave).evaluate((pane: any) => {
        const view = pane.ownerDocument.defaultView;
        const read = (selector: string) => [...pane.querySelectorAll(selector)].filter((element: any) => view.getComputedStyle(element).visibility !== "hidden" && element.offsetParent !== null).map((element: any) => ({ text: element.className + " " + (element.textContent ?? "").slice(0, 20), node: element.closest(".node")?.dataset.screen ?? element.dataset.lane ?? element.textContent, ...element.getBoundingClientRect().toJSON() })).filter(({ width, height }: { width: number; height: number }) => width > 0 && height > 0);
        return { cards: read(".card, .thumb, .enter"), names: read(".cap, .link, .lane") };
      });
      const overlap = (a: any, b: any) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1.5;
      const found = boxes.names.flatMap((name: any, at: number) => [...boxes.cards, ...boxes.names.slice(at + 1)].filter((other: any) => overlap(name, other)).map((other: any) => `${name.text} × ${other.text}`));
      expect(found, `at ${await zoom(octave)}%`).toEqual([]);
    }
  });
});

test("moving close to a screen brings one line about it, and nothing counts as reviewed", async ({ lab }) => {
  const { octave } = await withChanges(lab, "line");
  const before = await news(octave);
  await inStudio(octave, "Fit all").click();
  await node(octave, "Template").getByRole("button", { name: "Template", exact: true }).click();
  await expect(panel(octave)).toHaveText(/Template · \d+ changes · 1 question/);
  await expect(studio(octave).getByRole("heading", { level: 2 })).toHaveText("Template");

  await test.step("the page on the map takes clicks and keeps what was done in it", async () => {
    await still(octave);
    const page = octave.page.frameLocator('iframe[title="Template · E1"]');
    await page.locator("button.main").evaluate((button: any) => button.addEventListener("click", () => (button.textContent = "Used")));
    await clickInPage(octave, "Template · E1", "button.main");
    await expect(page.locator("button.main")).toHaveText("Used");
    for (const name of ["Octies", "First run", "Template"]) {
      await inStudio(octave, "Fit all").click();
      await node(octave, name).getByRole("button", { name, exact: true }).click();
      await still(octave);
    }
    await expect(page.locator("button.main")).toHaveText("Used");
    await expect(place(octave, "Template · E1")).toHaveAttribute("data-used", "true");
    // The rest are pictures.
    expect(await map(octave).locator("iframe").count()).toBeLessThanOrEqual(4);
  });

  await test.step("an unchanged screen brings no panel", async () => {
    await inStudio(octave, "Fit all").click();
    await node(octave, "Report").getByRole("button", { name: "Report", exact: true }).click();
    await expect(studio(octave).getByRole("heading", { level: 2 })).toHaveText("Report");
    await expect(panel(octave)).toHaveCount(0);
  });

  await test.step("the line opens to the whole review, folds again and closes with the screen still there", async () => {
    await inStudio(octave, "Fit all").click();
    await node(octave, "Template").getByRole("button", { name: "Template", exact: true }).click();
    await panel(octave).getByRole("button", { name: /Template/ }).click();
    await expect(panel(octave).getByRole("heading", { level: 3 })).toHaveText("Template · The schedule is a week you click");
    await panel(octave).getByRole("button", { name: "Show only one line" }).click();
    await expect(panel(octave).getByRole("heading")).toHaveCount(0);
    await panel(octave).getByRole("button", { name: "Close review" }).click();
    await expect(panel(octave)).toHaveCount(0);
    await expect(studio(octave).getByRole("heading", { level: 2 })).toHaveText("Template");
  });
  expect(await news(octave)).toEqual(before);

  await test.step("the focused mode leads back to the same place", async () => {
    await inStudio(octave, "Zoom out").click();
    const place = await camera(octave);
    await node(octave, "Template").getByRole("button", { name: "Open Template in focused mode" }).click();
    await expect(octave.page.locator('iframe[title="Preview of E1"]')).toBeVisible();
    await expect(map(octave)).toBeHidden();
    await octave.screenshot("map-3-focused-mode");
    await inStudio(octave, "← Map").click();
    await expect(map(octave)).toBeVisible();
    expect(await camera(octave)).toBe(place);
    expect(await news(octave)).toEqual(before);
  });
});

test("a review goes from screen to screen, and its answers and notes go out as one message", async ({ lab }) => {
  const { octave, folder } = await withChanges(lab, "review");
  await inStudio(octave, "Show me what changed · 4 screens").click();
  const stops = panel(octave).getByRole("navigation", { name: "Screens in this review" }).getByRole("button");
  await expect(stops).toHaveText(["Octies", "Template", "Project setup", "Paused Octie"]);

  await test.step("a redesign lists what silently disappeared, and nothing about looks", async () => {
    await expect(panel(octave).getByRole("heading", { level: 3 })).toHaveText("Octies · Octies are cards now");
    const list = panel(octave).getByRole("group", { name: "What changed" }).getByRole("button");
    await expect(list.nth(0)).toHaveText(/Every card says/);
    await expect(list.nth(1)).toHaveText(/Recent activity is new/);
    await expect(list.filter({ hasText: "“Search” is gone" })).toHaveText(/Not mentioned by the agent/);
    await expect(list.filter({ hasText: /Colors|Spacing/ })).toHaveCount(0);
  });

  await test.step("something that is gone is shown on the earlier page, and opens no comment", async () => {
    await panel(octave).getByRole("button", { name: /“Search” is gone/ }).click();
    await expect(panel(octave).getByRole("button", { name: "Before" })).toHaveAttribute("aria-pressed", "true");
    await expect(node(octave, "Octies").locator(".mark[data-shown]")).toHaveCount(1);
    await expect(studio(octave).locator(".comment-note")).toHaveCount(0);
    await still(octave);
    await octave.screenshot("map-4-gone");
    await panel(octave).getByRole("button", { name: "Side by side" }).click();
    await expect(node(octave, "Octies").getByRole("article")).toHaveCount(2);
    await still(octave);
    await octave.screenshot("map-5-side");
  });

  await test.step("nothing is chosen in advance, and an idea becomes a note only by a click", async () => {
    await expect(panel(octave).getByRole("textbox", { name: "Note" })).toHaveValue("");
    await panel(octave).getByRole("button", { name: "Bring back the search field" }).click();
    await expect(panel(octave).getByRole("textbox", { name: "Note" })).toHaveValue("Bring back the search field");
    await expect(panel(octave).getByRole("status").last()).toHaveText(/Kept/);
    await panel(octave).getByRole("button", { name: "Next: Template →" }).click();
    await expect(panel(octave).getByRole("heading", { level: 3 })).toHaveText(/^Template/);
    await expect(panel(octave).locator('.review-options [aria-pressed="true"]')).toHaveCount(0);
    await expect(panel(octave)).toContainText("Moving on leaves the question open.");
    await panel(octave).getByRole("button", { name: /No, only the template/ }).click();
  });

  await test.step("a passed stop is reviewed, and the rest stays new when someone leaves", async () => {
    await panel(octave).getByRole("button", { name: "Next: Project setup →" }).click();
    await expect.poll(() => news(octave)).toEqual(["List of sources", "One sentence"]);
    await panel(octave).getByRole("button", { name: "Close review" }).click();
    await expect(inStudio(octave, "Show me what changed · 2 screens")).toBeVisible();
    await inStudio(octave, "Show me what changed · 2 screens").click();
    await panel(octave).getByRole("button", { name: /Go on with F1/ }).click();
    await panel(octave).getByRole("button", { name: "Next: Paused Octie →" }).click();
    await expect(panel(octave).getByRole("button", { name: /Anyone in the project/ })).toHaveAttribute("aria-pressed", "false");
    await panel(octave).getByRole("button", { name: "Finish review" }).click();
    await expect(studio(octave).locator(".review-end")).toHaveText(/1 question stays open\. What you passed isn’t approved\./);
    expect((await workspace(octave)).designs.approvals).toEqual([]);
    await octave.screenshot("map-6-finished");
  });

  await test.step("one message has the note, the answer and the choice, and leaves out what nobody chose", async () => {
    await expect(octave.page.locator(".composer")).toContainText("Sends 1 comment and 2 answers");
    await octave.message.press("ControlOrMeta+Enter");
    await expect.poll(() => lastMessage(octave)).toContain("Bring back the search field");
    const text = await lastMessage(octave);
    expect(text).toContain("Template: “May a project change the schedule?” No, only the template");
    expect(text).toContain("Project setup: go on with F1. A1 is set aside. This approves nothing yet.");
    expect(text).not.toMatch(/Show failed runs first|Anyone in the project|Who may start/);
    await expect.poll(async () => (await workspace(octave)).designs.revisions.filter(({ isSetAside }) => isSetAside).map(({ title }) => title)).toEqual(["One sentence"]);
    expect((await workspace(octave)).designs.approvals).toEqual([]);
    await expect(inStudio(octave, "Go through open questions · 1")).toBeVisible();
    await octave.finishLatest(4);
  });

  await test.step("what changes and changes back is no change", async () => {
    const [octies] = changedPages;
    await reply(octave, folder, [{ ...octies!, html: octies!.html.replace("Recent activity", "Latest activity") }], undefined, "Rename it");
    await expect(inStudio(octave, "Show me what changed · 2 screens")).toBeVisible();
    await reply(octave, folder, [octies!], undefined, "Undo that");
    await expect(inStudio(octave, "Go through open questions · 1")).toBeVisible();
  });
});

test("comment mode works on parts, whole screens and empty places", async ({ lab }) => {
  const { octave } = await withChanges(lab, "comments");
  await inStudio(octave, "Fit all").click();
  await still(octave);
  const { mouse, keyboard } = octave.page;
  const field = octave.page.getByRole("textbox", { name: /^Comment/ });
  const before = await camera(octave);
  await keyboard.press("c");
  await expect(studio(octave).locator(".map-header .comment-toggle")).toHaveAttribute("aria-pressed", "true");
  expect(await camera(octave)).toBe(before);

  await test.step("far out, a click is about the whole screen", async () => {
    const box = (await node(octave, "Report").getByRole("article").boundingBox())!;
    await mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(field).toBeFocused();
    await keyboard.type("Shorter, please");
    await still(octave);
    await octave.screenshot("map-7-whole-screen");
    await keyboard.press("Enter");
  });

  await test.step("a click between the screens says what is missing there", async () => {
    const pane = (await map(octave).boundingBox())!;
    await mouse.click(pane.x + 60, pane.y + pane.height - 90);
    await expect(field).toBeFocused();
    await keyboard.type("A screen for the history");
    await keyboard.press("Enter");
  });

  await test.step("up close, a click is about a part and triggers nothing", async () => {
    // The names stay buttons, so nobody has to leave the mode to go somewhere else.
    const title = (await node(octave, "Template").getByRole("button", { name: "Template", exact: true }).boundingBox())!;
    await mouse.click(title.x + 10, title.y + title.height / 2);
    await still(octave);
    await expect(studio(octave).getByRole("heading", { level: 2 })).toHaveText("Template");
    await clickInPage(octave, "Template · E1", "button.main");
    await expect(field).toBeFocused();
    await keyboard.type("Say what happens next");
    await octave.screenshot("map-8-part");
  });

  await test.step("all of them go out together, with the one that is still open", async () => {
    await expect(studio(octave).getByRole("heading", { level: 2 })).toHaveText("Template");
    await octave.message.fill("Three things");
    await octave.message.press("ControlOrMeta+Enter");
    await expect.poll(() => lastMessage(octave)).toContain("Three things");
    const text = await lastMessage(octave);
    for (const words of ["Shorter, please", "A screen for the history", "Say what happens next", "Use template"]) expect(text).toContain(words);
    await expect.poll(async () => (await workspace(octave)).designComments.length).toBe(0);
    await inStudio(octave, "Fit all").focus();
    await keyboard.press("Escape");
    await expect(studio(octave).locator(".map-header .comment-toggle")).toHaveAttribute("aria-pressed", "false");
  });
});

test("the Studio takes the whole window, with the message below and the conversation on demand", async ({ lab }) => {
  const { octave } = await withChanges(lab, "wide");
  await octave.message.fill("Half a thought");
  await inStudio(octave, "Show me what changed · 4 screens").click();
  await panel(octave).getByRole("textbox", { name: "Note" }).fill("Larger cards");
  await inStudio(octave, "Expand Studio").click();
  await expect.poll(async () => (await studio(octave).boundingBox())!.width).toBeGreaterThan(1450);
  await expect(octave.message).toHaveValue("Half a thought");
  await expect(panel(octave).getByRole("textbox", { name: "Note" })).toHaveValue("Larger cards");
  await still(octave);
  await octave.screenshot("map-9-wide");
  const before = await camera(octave);
  await inStudio(octave, "Conversation").click();
  const close = octave.page.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeVisible();
  await expect(octave.page.locator(".bubble").last()).toBeInViewport();
  await octave.screenshot("map-10-talk");
  await close.click();
  await expect(close).toHaveCount(0);
  expect(await camera(octave)).toBe(before);
  await inStudio(octave, "Shrink Studio").click();
  await expect(octave.message).toHaveValue("Half a thought");
  await expect(panel(octave).getByRole("heading", { level: 3 })).toHaveText(/^Octies/);
  await inStudio(octave, "Expand Studio").click();
  await octave.message.fill("All of it");
  await octave.message.press("ControlOrMeta+Enter");
  await expect.poll(() => lastMessage(octave)).toContain("Larger cards");
});

test("a page that fails or never ends blocks nothing", async ({ lab }) => {
  const { octave, folder } = await openMap(lab, "hanging");
  const flows = [{ name: "Set up an Octie", order: 9, action: "", change: "" }];
  await reply(octave, folder, [
    { path: "endless/v1", html: "<!doctype html><title>Endless</title><h1>Endless</h1><script>for (;;) {}</script>", design: { title: "Endless", flows } },
    { path: "drawn/v1", html: "<!doctype html><title>Drawn</title><style>body{margin:0}</style><div id=root></div><script>root.innerHTML = '<h1>Drawn by a script</h1>'; root.style = 'background:#114488;color:#fff;height:660px'</script>", design: { title: "Drawn", flows: [{ ...flows[0]!, order: 10 }] } },
  ], undefined, "Two more");
  await pictureIsSeen(octave, "Drawn");
  // What the script drew is on the picture.
  await inStudio(octave, "Fit all").click();
  await still(octave);
  const taken = (await node(octave, "Drawn").locator("img.picture").screenshot()).toString("base64");
  const [blue, green, red] = await octave.app.evaluate(({ nativeImage }, data) => {
    const image = nativeImage.createFromDataURL(`data:image/png;base64,${data}`);
    const { width, height } = image.getSize();
    return [...image.crop({ x: Math.floor(width / 2), y: Math.floor(height * 0.7), width: 1, height: 1 }).toBitmap()];
  }, taken);
  expect([Math.abs(red! - 0x11), Math.abs(green! - 0x44), Math.abs(blue! - 0x88)].every((off) => off < 12), `${red} ${green} ${blue}`).toBe(true);
  await expect(node(octave, "Endless")).toContainText("No picture", { timeout: 30_000 });
  await expect(node(octave, "Endless").getByRole("button", { name: "Open Endless in focused mode" })).toBeEnabled();
  await inStudio(octave, "Fit all").click();
  await still(octave);
  await octave.screenshot("map-11-no-picture");
});

test("thirty screens stay smooth, and only pictures are loaded", async ({ lab }) => {
  test.setTimeout(120_000);
  const { octave, folder } = await openMap(lab, "thirty");
  const pages = Array.from({ length: 30 }, (_, index): MapPage => ({
    path: `screen-${index}/v1`,
    html: firstPages[index % firstPages.length]!.html.replace("<h1>", `<h1>${index}. `),
    design: { title: `Screen ${index}`, purpose: "One of many.", flows: [{ name: `Flow ${Math.floor(index / 6)}`, order: index % 6, action: "Go on", change: "" }] },
  }));
  await reply(octave, folder, pages, undefined, "Many");
  await expect.poll(async () => (await workspace(octave)).designs.revisions.length).toBe(30 + firstPages.length);
  await inStudio(octave, "Fit all").click();
  for (const index of [0, 29]) await pictureIsSeen(octave, `Screen ${index}`);
  await expect(map(octave).locator("iframe")).toHaveCount(0);
  await still(octave);
  await octave.screenshot("map-12-thirty");
  const pane = (await map(octave).boundingBox())!;
  await octave.page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  const measured = octave.page.evaluate<{ frames: number; slow: number; longest: number }>(`new Promise((done) => {
    const gaps = [];
    let last = performance.now();
    const began = last;
    const step = (now) => { gaps.push(now - last); last = now; now - began < 2500 ? requestAnimationFrame(step) : done({ frames: gaps.length, slow: gaps.filter((gap) => gap > 50).length, longest: Math.max(...gaps) }); };
    requestAnimationFrame(step);
  })`);
  for (let turn = 0; turn < 60; turn += 1) {
    await octave.page.mouse.wheel(turn % 2 ? 40 : -30, turn % 3 ? 20 : -40);
    if (turn % 10 === 0) await inStudio(octave, turn % 20 ? "Zoom out" : "Zoom in").click();
  }
  const { frames, slow, longest } = await measured;
  console.log(`30 screens: ${frames} frames in 2.5 s, ${slow} over 50 ms, longest ${Math.round(longest)} ms`);
  expect(slow).toBeLessThan(frames / 10);
});

test("notes, answers and choices stay when sending fails, and one comment can go ahead of them", async ({ lab }) => {
  const { octave } = await withChanges(lab, "failing");
  await inStudio(octave, "Show me what changed · 4 screens").click();
  await panel(octave).getByRole("textbox", { name: "Note" }).fill("Larger cards");
  await panel(octave).getByRole("button", { name: "Next: Template →" }).click();
  await panel(octave).getByRole("button", { name: /Yes, for itself/ }).click();
  const composer = octave.page.locator(".composer");
  await expect(composer).toContainText("Sends 1 comment and 1 answer");

  await test.step("a failed message loses nothing", async () => {
    const fail = await delayNextComment(octave, "message.submit");
    await octave.message.fill("Both, please");
    await octave.message.press("ControlOrMeta+Enter");
    await expect.poll(() => octave.app.evaluate(() => "failSave" in globalThis)).toBe(true);
    await fail();
    await expect(composer).toContainText("Your message was not sent.");
    await expect(octave.message).toHaveValue("Both, please");
    await expect(panel(octave).getByRole("button", { name: /Yes, for itself/ })).toHaveAttribute("aria-pressed", "true");
    await panel(octave).getByRole("button", { name: "Back" }).click();
    await expect(panel(octave).getByRole("textbox", { name: "Note" })).toHaveValue("Larger cards");
    await panel(octave).getByRole("button", { name: "Next: Template →" }).click();
  });

  await test.step("Send comment sends that one alone, and the review stays where it is", async () => {
    await still(octave);
    await inStudio(octave, "Comment").click();
    await clickInPage(octave, "Template · E1", "button.main");
    await octave.page.getByRole("textbox", { name: /^Comment/ }).fill("Say what happens next");
    await octave.page.getByRole("button", { name: /^Send comment/ }).click();
    await expect.poll(() => lastMessage(octave)).toContain("Say what happens next");
    expect(await lastMessage(octave)).not.toMatch(/Larger cards|Yes, for itself|Both, please/);
    await expect(panel(octave).getByRole("heading", { level: 3 })).toHaveText(/^Template/);
    await expect(octave.message).toHaveValue("Both, please");
    await octave.finishLatest(4);
  });

  await test.step("the next message takes the rest", async () => {
    await octave.message.press("ControlOrMeta+Enter");
    await expect.poll(() => lastMessage(octave)).toContain("Both, please");
    const text = await lastMessage(octave);
    expect(text).toContain("Larger cards");
    expect(text).toContain("Yes, for itself");
  });
});

test("the conversation leads to its screen on the map, and new changes leave the view alone", async ({ lab }) => {
  const { octave, folder } = await withChanges(lab, "links");
  const mockups = octave.page.locator(".reply-designs button");

  await test.step("a mockup in the conversation opens its screen", async () => {
    await mockups.filter({ hasText: "List of sources" }).first().click();
    await expect(studio(octave).getByRole("heading", { level: 2 })).toHaveText(/^Project setup/);
    await expect(place(octave, "Project setup · F1")).toHaveAttribute("data-used", "true");
  });

  await test.step("approving one of two versions decides which goes on, and leaves the other", async () => {
    await inStudio(octave, "Approve").click();
    await expect.poll(async () => (await workspace(octave)).designs.approvals.length).toBe(1);
    await expect(inStudio(octave, "Set aside")).toBeDisabled();
    await expect(node(octave, "Project setup").locator(".card[data-revision]")).toHaveCount(2);
    await expect(inStudio(octave, "Show me what changed · 4 screens")).toHaveCount(0);
  });

  await test.step("what was set aside is small beneath its screen, and the conversation opens it in full", async () => {
    await node(octave, "Project setup").getByRole("button", { name: "Set aside Project setup A1" }).click();
    const small = node(octave, "Project setup").getByRole("button", { name: /which was set aside/ });
    await expect(small).toHaveCount(1);
    await mockups.filter({ hasText: "One sentence" }).last().click();
    await expect(small).toHaveCount(0);
    await expect(node(octave, "Project setup").locator(".card[data-revision]")).toHaveCount(2);
    await still(octave);
    await octave.screenshot("map-13-unfolded");
  });

  await test.step("a version that was replaced opens as it was, in focused mode", async () => {
    await mockups.filter({ hasText: "Octies list" }).first().click();
    await expect(octave.page.locator('iframe[title="Preview of B1"]')).toBeVisible();
    await inStudio(octave, "← Map").click();
  });

  await test.step("changes that arrive meanwhile only raise the count", async () => {
    await inStudio(octave, "Fit all").click();
    await inStudio(octave, "Zoom in").click();
    await still(octave);
    const before = await camera(octave);
    const report = firstPages.find(({ path }) => path === "report/v1")!;
    const count = async () => Number(/\d+/.exec((await studio(octave).locator(".map-review").textContent())!)![0]);
    const waiting = await count();
    await reply(octave, folder, [{ ...report, html: report.html.replace("12 issues", "14 issues") }], undefined, "Count again");
    await expect.poll(count).toBe(waiting + 1);
    expect(await camera(octave)).toBe(before);
  });

  await test.step("the button for the focused mode works with the keyboard", async () => {
    const enter = node(octave, "Report").getByRole("button", { name: "Open Report in focused mode" });
    await node(octave, "Report").getByRole("button", { name: "Report", exact: true }).focus();
    for (let press = 0; press < 5 && !(await enter.evaluate((button: any) => button.matches(":focus"))); press += 1) await octave.page.keyboard.press("Tab");
    await expect(enter).toBeFocused();
    await still(octave);
    await expect(enter).toBeInViewport();
    await octave.page.keyboard.press("Enter");
    await expect(octave.page.locator('iframe[title="Preview of C1"]')).toBeVisible();
    await expect(node(octave, "Notification").getByRole("button", { name: /focused mode/ })).toHaveCount(0);
  });
});

test("phone screens keep their shape, and long words above them stay in view and apart", async ({ lab }) => {
  const { octave, folder } = await openMap(lab, "phones", { pane: 620, window: [1340, 808] });
  const long = "The guest sees which tables are free tonight and taps one of them, and the form that follows already knows the table, the time and the number of seats, so nobody has to type any of that again.";
  const pages = ["Tables", "Booking", "Confirmed"].map((title, index): MapPage => ({
    path: `${title.toLowerCase()}/v1`,
    html: `<!doctype html><title>${title}</title><meta name=viewport content="width=device-width"><h1>${title}</h1><p style="height:1500px">Long</p><p>The end</p>`,
    design: { title, screen: title, purpose: "Pick a free table for tonight, for as many people as there are.", device: "phone", flows: [{ name: "Book", order: index, action: "Book this table", change: "" }], review: { title: "A plain list of tables", reason: long, changes: [] } },
  }));
  for (const { path } of firstPages) rmSync(join(folder, path), { recursive: true });
  await reply(octave, folder, pages, undefined, "For the phone");
  await expect.poll(async () => (await workspace(octave)).designs.revisions.length).toBe(3);
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  await octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await expect(map(octave)).toBeVisible();
  await paneSettled(octave.page);
  await still(octave);
  await octave.screenshot("map-14-phones");
  const pane = (await map(octave).boundingBox())!;
  const name = (await node(octave, "Tables").getByRole("button", { name: "Tables", exact: true }).boundingBox())!;
  expect(name.y).toBeGreaterThanOrEqual(pane.y);
  const { width, height } = (await node(octave, "Tables").getByRole("article").boundingBox())!;
  expect(height).toBeGreaterThan(width * 1.7);

  for (const level of ["Screens", "Detail"]) {
    await inStudio(octave, level).click();
    await still(octave);
    const caps = await map(octave).locator(".cap").evaluateAll((all) => all.map((cap) => (cap as any).getBoundingClientRect().toJSON() as { left: number; right: number; bottom: number; top: number }));
    const cards = await map(octave).locator(".card").evaluateAll((all) => all.map((card) => (card as any).getBoundingClientRect().toJSON() as { left: number; right: number; bottom: number; top: number }));
    for (const [index, cap] of caps.entries()) for (const other of [...caps.slice(index + 1), ...cards]) expect(cap.right <= other.left + 1 || other.right <= cap.left + 1 || cap.bottom <= other.top + 1 || other.bottom <= cap.top + 1, `${level} ${index}`).toBe(true);
  }
});
