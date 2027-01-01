import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Page } from "@playwright/test";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { expectNear } from "../support/near.ts";

const samples = [
  { name: "Field Notes", titles: ["Offline drafts", "Search by date", "Share a notebook"] },
  { name: "Atlas", titles: ["Map labels"] },
  { name: "Website", titles: ["Update pricing", "Smaller images"] },
  { name: "Sandbox", titles: [] },
];

async function openProjects(lab: Lab, profile: string) {
  const octave = await lab.open(profile);
  await octave.page.evaluate(async (samples) => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    for (const { name, titles } of samples) {
      const project = { id: name, name, color: "#268678", agentOverride: null };
      await octave.createProject(project, `${name} first`);
      for (const title of titles) {
        await octave.createDiscussion(title, name);
        await octave.renameDiscussion(title, title);
      }
      await octave.closeDiscussion(`${name} first`);
    }
  }, samples);
  await expect(names(octave.page)).toHaveText(["OES", "Octave", "Field Notes", "Atlas", "Website", "Sandbox"]);
  await expect(section(octave.page, "Field Notes").locator(".discussion")).toHaveCount(3);
  return octave;
}

const names = (page: Page) => page.locator(".project-link > span:last-child");
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const link = (page: Page, name: string) => section(page, name).locator(".project-link");
const top = async (page: Page, name: string) => (await section(page, name).boundingBox())!.y;
const moving = (page: Page) => page.locator(".projects[data-moving]");
const arrived = (page: Page) => expect.poll(() => page.locator(".projects").evaluate((list) =>
  Array.from(list.children).every((item: any) => item.getAnimations().length === 0 && !item.className))).toBe(true);
const saved = (page: Page) => page.evaluate(async () =>
  (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).projects.map(({ name }) => name));
const shot = (page: Page, name: string) => page.screenshot({ path: `test-reports/screenshots/project-order-${name}.png`, animations: "disabled" });

/** Takes a project in hand and returns where the pointer is. */
async function grab(page: Page, name: string) {
  await arrived(page);
  await link(page, name).scrollIntoViewIfNeeded();
  const box = (await link(page, name).boundingBox())!;
  const at = { x: box.x + 70, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  return at;
}

async function dragTo(page: Page, name: string, y: number) {
  const at = await grab(page, name);
  await page.mouse.move(at.x, y, { steps: 8 });
  await expect(moving(page)).toHaveCount(1);
}

async function resize(octave: Instance, height: number) {
  await octave.app.evaluate(({ BrowserWindow }, height) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1100, height), height);
  await expect.poll(() => octave.page.evaluate(() => (globalThis as any).innerHeight)).toBe(height);
}

test("whole projects move by pointer and keyboard, and each profile keeps its order", async ({ lab }) => {
  const octave = await openProjects(lab, "order-one");
  const { page } = octave;
  await resize(octave, 820);
  await octave.openRow("Octave", "Agent diagnostics");
  const selected = page.locator('.discussion[aria-current="true"] .title');
  await expect(selected.first()).toHaveText("Agent diagnostics");
  const sessions = () => page.locator(".projects > section").evaluateAll((items) => Object.fromEntries(items.map((item) =>
    [item.ariaLabel, Array.from(item.querySelectorAll(".discussion .title"), (title: any) => title.textContent)])));
  const before = await sessions();
  expect(before["Octave"]).toContain("Passenger types");
  await section(page, "Atlas").locator(".project-toggle").click();
  await expect(section(page, "Atlas").locator(".project-fold")).toHaveAttribute("inert");
  await shot(page, "before");

  await test.step("an expanded project goes to the top", async () => {
    await dragTo(page, "Field Notes", 90);
    await shot(page, "dragging-up");
    await page.mouse.up();
    await expect(names(page)).toHaveText(["Field Notes", "OES", "Octave", "Atlas", "Website", "Sandbox"]);
  });
  await test.step("a collapsed one goes to the end", async () => {
    await dragTo(page, "Atlas", 800);
    await page.mouse.up();
    await expect(names(page)).toHaveText(["Field Notes", "OES", "Octave", "Website", "Sandbox", "Atlas"]);
  });
  await test.step("an empty one goes to the middle", async () => {
    await arrived(page);
    const at = await grab(page, "Sandbox");
    await page.mouse.move(at.x, at.y + (await top(page, "Octave")) - (await top(page, "Sandbox")), { steps: 8 });
    await page.mouse.up();
    await expect(names(page)).toHaveText(["Field Notes", "OES", "Sandbox", "Octave", "Website", "Atlas"]);
  });
  await arrived(page);
  await shot(page, "dropped");
  expect(await sessions()).toEqual(before);
  await expect(selected.first()).toHaveText("Agent diagnostics");
  await expect(page.locator(".project-link[aria-current]")).toHaveCount(0);
  await expect(section(page, "Atlas").locator(".project-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(section(page, "Website").locator(".project-toggle")).toHaveAttribute("aria-expanded", "true");

  await test.step("Escape brings everything back", async () => {
    await dragTo(page, "Website", 120);
    await page.keyboard.press("Escape");
    await expect(moving(page)).toHaveCount(0);
    await page.mouse.up();
    await expect(names(page)).toHaveText(["Field Notes", "OES", "Sandbox", "Octave", "Website", "Atlas"]);
    await expect(page.locator(".project-link[aria-current]")).toHaveCount(0);
  });

  await test.step("sessions still move within their project", async () => {
    await section(page, "Website").locator(".discussion").first().press("Alt+ArrowDown");
    await expect(section(page, "Website").locator(".discussion .title")).toHaveText(before["Website"]!.toReversed() as string[]);
    await expect(names(page)).toHaveText(["Field Notes", "OES", "Sandbox", "Octave", "Website", "Atlas"]);
  });

  await test.step("quick keyboard moves keep the focus, and the last one counts", async () => {
    await link(page, "OES").focus();
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown"]) await page.keyboard.press(`Alt+${key}`);
    await expect(names(page)).toHaveText(["Field Notes", "Sandbox", "Octave", "Website", "Atlas", "OES"]);
    await expect(link(page, "OES")).toBeFocused();
    await expect(page.locator(".move-announcement")).toHaveText("OES moved to position 6 of 6.");
    await page.keyboard.press("Alt+ArrowUp");
    await expect(link(page, "OES")).toBeFocused();
    await shot(page, "keyboard");
  });
  const order = ["Field Notes", "Sandbox", "Octave", "Website", "OES", "Atlas"];
  await expect.poll(() => saved(page)).toEqual(order);

  await test.step("a click opens the project, and a new one comes last", async () => {
    await link(page, "Website").click();
    await expect(link(page, "Website")).toHaveAttribute("aria-current", "page");
    await page.getByRole("button", { name: "New project", exact: true }).click();
    await page.getByRole("textbox", { name: "Project name" }).fill("Newcomer");
    await page.keyboard.press("Enter");
    await expect(names(page)).toHaveText([...order, "Newcomer"]);
  });
  await octave.quit();

  const other = await lab.open("order-two");
  await expect(names(other.page)).toHaveText(["OES", "Octave"]);
  await other.quit();
  const again = await lab.open("order-one");
  await expect(names(again.page)).toHaveText([...order, "Newcomer"]);
  await again.quit();
});

test("a project stays below the pointer through quick turns, and its neighbors never overshoot", async ({ lab }) => {
  const octave = await openProjects(lab, "order-motion");
  const { page } = octave;
  await resize(octave, 820);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const at = await grab(page, "Atlas");
  const offset = at.y - (await top(page, "Atlas"));
  await page.evaluate(() => {
    const { document, requestAnimationFrame } = globalThis as any;
    const frames: { y: number; tops: Record<string, number> }[] = [];
    let y = 0;
    document.addEventListener("pointermove", (event: { clientY: number }) => { y = event.clientY; }, true);
    Object.assign(globalThis, { frames });
    requestAnimationFrame(function sample() {
      const tops = Object.fromEntries(Array.from(document.querySelectorAll(".projects > section"), (item: any) => [item.ariaLabel, item.getBoundingClientRect().top]));
      if (document.querySelector(".projects[data-moving]")) frames.push({ y, tops });
      requestAnimationFrame(sample);
    });
  });
  const size = (await section(page, "Atlas").boundingBox())!.height;
  const rest = Object.fromEntries(await Promise.all(["OES", "Octave", "Field Notes", "Website", "Sandbox"].map(async (name) => [name, await top(page, name)] as const)));
  for (const by of [-60, -150, -40, 50, 110, -20, -170, 90, 0, -130]) await page.mouse.move(at.x, at.y + by, { steps: 5 });
  const frames = await page.evaluate(() => (globalThis as unknown as { frames: { y: number; tops: Record<string, number> }[] }).frames);
  expect(frames.length).toBeGreaterThan(10);
  for (const { y, tops } of frames) {
    expectNear(tops["Atlas"], y - offset, 1.5);
    for (const [name, start] of Object.entries(rest)) {
      const isAbove = start < at.y;
      expect(tops[name]).toBeGreaterThanOrEqual(start - (isAbove ? 0 : size) - 1);
      expect(tops[name]).toBeLessThanOrEqual(start + (isAbove ? size : 0) + 1);
    }
  }
  const glides = () => page.locator(".projects").evaluate((list) => Array.from(list.children).flatMap((item: any) => item.getAnimations()).length);
  await page.mouse.up();
  expect(await glides()).toBeGreaterThan(0);
  await arrived(page);

  // A project that is still on its way is caught where it is.
  await link(page, "Atlas").focus();
  await page.keyboard.press("Alt+ArrowDown");
  const caught = (await link(page, "Atlas").boundingBox())!;
  await page.mouse.move(at.x, caught.y + caught.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await arrived(page);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const order = await names(page).allTextContents();
  await dragTo(page, "Atlas", 800);
  expect(await glides()).toBe(0);
  await page.mouse.up();
  expect(await glides()).toBe(0);
  await expect(names(page)).toHaveText([...order.filter((name) => name !== "Atlas"), "Atlas"]);
  await octave.quit();
});

test("the list scrolls below a held project at both edges", async ({ lab }) => {
  const octave = await openProjects(lab, "order-scroll");
  const { page } = octave;
  await resize(octave, 480);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const list = page.locator(".projects");
  const scrolled = () => list.evaluate((item) => item.scrollTop);
  const end = await list.evaluate((item) => item.scrollHeight - item.clientHeight);
  expect(end).toBeGreaterThan(80);
  const bounds = (await list.boundingBox())!;
  const at = await grab(page, "OES");
  const offset = at.y - (await top(page, "OES"));
  const low = bounds.y + bounds.height - 22;
  await page.mouse.move(at.x, low, { steps: 6 });
  await expect.poll(scrolled).toBeGreaterThan(20);
  expectNear(await top(page, "OES"), low - offset, 2);
  await expect.poll(async () => Math.abs((await scrolled()) - end)).toBeLessThanOrEqual(1);
  await shot(page, "scrolled");
  // The wheel moves the list as well, and the project stays in hand.
  await page.mouse.move(at.x, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, -40);
  await expect.poll(scrolled).toBeLessThan(end - 20);
  await expect.poll(async () => Math.abs((await top(page, "OES")) - (bounds.y + bounds.height / 2 - offset))).toBeLessThanOrEqual(2);
  await page.mouse.move(at.x, bounds.y + bounds.height + 30, { steps: 4 });
  await expect.poll(async () => Math.abs((await scrolled()) - end)).toBeLessThanOrEqual(1);
  const position = await scrolled();
  await page.mouse.up();
  await expect(names(page)).toHaveText(["Octave", "Field Notes", "Atlas", "Website", "Sandbox", "OES"]);
  expectNear(await scrolled(), position);

  await dragTo(page, "OES", bounds.y + 4);
  await expect.poll(scrolled).toBe(0);
  await page.mouse.up();
  await expect(names(page)).toHaveText(["OES", "Octave", "Field Notes", "Atlas", "Website", "Sandbox"]);

  // Keyboard moves bring the project along into view.
  await link(page, "OES").focus();
  for (let step = 0; step < 5; step += 1) await page.keyboard.press("Alt+ArrowDown");
  await arrived(page);
  await expect(link(page, "OES")).toBeFocused();
  await expect(link(page, "OES")).toBeInViewport({ ratio: 1 });
  await octave.quit();
});

test("a failed save brings back the last saved order and says so", async ({ lab }) => {
  const octave = await openProjects(lab, "order-failure");
  const { page } = octave;
  await octave.app.evaluate(({ ipcMain }) => {
    const shared = globalThis as unknown as { failing: boolean };
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => (shared.failing && input.type === "projects.order" ? Promise.reject(new Error("Failed")) : original(event, input)));
  });
  const fail = (failing: boolean) => octave.app.evaluate((_, failing) => { Object.assign(globalThis, { failing }); }, failing);
  await link(page, "Atlas").press("Alt+ArrowUp");
  const order = ["OES", "Octave", "Atlas", "Field Notes", "Website", "Sandbox"];
  await expect.poll(() => saved(page)).toEqual(order);
  await fail(true);
  await link(page, "Atlas").press("Alt+ArrowUp");
  const alert = page.getByRole("alert").filter({ hasText: "Could not save the order of the projects" });
  await expect(alert).toBeVisible();
  await expect(names(page)).toHaveText(order);
  await shot(page, "failed");
  await fail(false);
  await link(page, "Sandbox").press("Alt+ArrowUp");
  await expect(alert).toHaveCount(0);
  await expect.poll(() => saved(page)).toEqual(["OES", "Octave", "Atlas", "Field Notes", "Sandbox", "Website"]);
  await octave.quit();
});

test("an open implementation stays open while its project moves", async ({ lab }) => {
  const octave = await openProjects(lab, "order-work");
  const { page } = octave;
  await resize(octave, 820);
  await octave.app.evaluate(({ ipcMain }, planningDiscussionId) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      const result = await original(event, input);
      if (input.type !== "workspace.get") return result;
      return { ...result, implementations: [{
        id: "work", discussionId: "work", planningDiscussionId, repositoryId: "sample", repositoryName: "Sample",
        scope: { type: "goal", title: "Collect logs", markdown: "Collect logs" }, baseRef: "refs/heads/main", base: "base", targetRef: null, branch: null,
        agent: { backendId: "sample", modelId: null, thinkingId: null }, setupCommand: null, setup: { state: "none", exitCode: null, output: "" },
        status: "started", issue: null, isDropped: false, completion: null,
      }] };
    });
  }, fixtureIds.diagnostics);
  await page.evaluate(async (projectId) => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    await octave.createDiscussion("work", projectId);
    await octave.renameDiscussion("work", "Collect logs");
  }, fixtureIds.octave);
  await page.reload();
  const work = section(page, "Octave").locator(".sessions .discussion").filter({ hasText: "Collect logs" });
  if (await section(page, "Octave").locator('.session-toggle[aria-expanded="false"]').count()) await section(page, "Octave").locator(".session-toggle").first().click();
  await work.click();
  await expect(work).toHaveAttribute("aria-current", "true");
  await arrived(page);
  await dragTo(page, "Octave", 620);
  await shot(page, "implementation-dragging");
  await page.mouse.up();
  await expect(names(page).first()).toHaveText("OES");
  await expect(names(page).nth(1)).not.toHaveText("Octave");
  await expect(work).toHaveAttribute("aria-current", "true");
  await expect(work).toBeVisible();
  await arrived(page);
  await shot(page, "implementation-dropped");
  await octave.quit();
});
