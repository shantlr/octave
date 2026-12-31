import { openDiscussionReview } from "../support/discussion-review.ts";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test, type Instance } from "../support/lab.ts";
import { createApp } from "../support/review-demo.ts";
import { paneSettled } from "../support/right-pane.ts";

type Window = { octave: OctaveBridge };
type Point = { closest(selector: string): { getAttribute(name: string): string | null } | null } | null;
type Dom = { document: { elementFromPoint(x: number, y: number): Point } };
type Scrolled = { scrollTop: number; scrollHeight: number; clientHeight: number; querySelectorAll(selector: string): Iterable<{ textContent: string; getBoundingClientRect(): { top: number } }>; getBoundingClientRect(): { top: number } };

const handle = (page: Page, name: string) => page.getByRole("separator", { name, exact: true });
const now = (divider: Locator) => divider.getAttribute("aria-valuenow").then(Number);
const middle = async (divider: Locator) => {
  const box = (await divider.boundingBox())!;
  return Math.floor(box.x + box.width / 2);
};

/** The width of the pane on screen and the one the divider tells are the same. */
async function expectWidth(divider: Locator, pane: Locator, width: number) {
  await expect(divider).toHaveAttribute("aria-valuenow", String(width));
  await expect.poll(async () => Math.abs((await pane.boundingBox())!.width - width)).toBeLessThanOrEqual(1);
}

/** How far the divider can be grabbed to the left and to the right of its line. */
const reach = async (page: Page, name: string, y: number) => {
  const x = await middle(handle(page, name));
  return page.evaluate(
    ({ x, y, name }) => {
      const { document } = globalThis as unknown as Dom;
      const isHandle = (at: number) => document.elementFromPoint(at, y)?.closest("[role=separator]")?.getAttribute("aria-label") === name;
      const far = (step: number) => {
        let count = 0;
        while (count < 20 && isHandle(x + (count + 1) * step + 0.5)) count += 1;
        return count;
      };
      return [far(-1), far(1)];
    },
    { x, y, name },
  );
};

/** The last move and the release arrive together, before a frame could show the move. */
async function flick(page: Page, from: number, to: number, y: number) {
  const input = await page.context().newCDPSession(page);
  const mouse = (type: "mouseMoved" | "mousePressed" | "mouseReleased", x: number, buttons: number) => input.send("Input.dispatchMouseEvent", { type, x, y, buttons, button: type === "mouseMoved" && !buttons ? "none" : "left", clickCount: 1 });
  await mouse("mouseMoved", from, 0);
  await Promise.all([mouse("mousePressed", from, 1), mouse("mouseMoved", (from + to) / 2, 1), mouse("mouseMoved", to, 1), mouse("mouseReleased", to, 0)]);
  await input.detach();
}

async function openReview({ app, page }: Instance, repository: string) {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, repository);
  await page.evaluate(async (projectId) => {
    const { review } = (globalThis as unknown as Window).octave;
    const chosen = await review.chooseRepository();
    if (chosen.status === "found") await review.saveRepositories(projectId, [chosen.path]);
  }, fixtureIds.octave);
}

test("all four dividers keep their name, limits, reach, keys and widths", async ({ lab }) => {
  const octave = await lab.open("dividers");
  const { page } = octave;
  await openReview(octave, createApp(join(lab.root, "app")));
  const diagnostics = () => octave.row("Octave", "Agent diagnostics").click();
  const review = async () => {
    await openDiscussionReview(page);
    await paneSettled(page);
    await expect(handle(page, "Resize files")).toBeVisible();
  };
  await diagnostics();
  await review();

  const cases = [
    { name: "Resize sidebar", pane: page.locator(".sidebar"), y: 500, min: 200, max: 420, start: 246, grows: 1, reach: [4, 4] },
    { name: "Resize files", pane: page.locator(".tree-pane"), y: 500, min: 160, max: 480, start: 240, grows: 1, reach: [5, 5] },
    { name: "Resize review", pane: page.locator(".review-pane"), y: 500, min: 360, max: 4096, start: 750, grows: -1, reach: [4, 4] },
  ];
  for (const { name, pane, y, min, max, start, grows, reach: expected } of cases) {
    await test.step(name, async () => {
      const divider = handle(page, name);
      await expect(divider).toHaveAttribute("aria-orientation", "vertical");
      await expect(divider).toHaveAttribute("aria-valuemin", String(min));
      await expect(divider).toHaveAttribute("aria-valuemax", String(max));
      await expect(divider).toHaveCSS("cursor", "col-resize");
      await expectWidth(divider, pane, start);
      expect(await reach(page, name, y)).toEqual(expected);
      await divider.press("ArrowRight");
      await expectWidth(divider, pane, start + 16 * grows);
      await divider.press("ArrowLeft");
      await expectWidth(divider, pane, start);
      // These keys belong to New discussion.
      for (const key of ["Home", "End", "Enter"]) await divider.press(key);
      await expectWidth(divider, pane, start);

      // Captured: the pointer leaves the divider, goes past the limit, and comes back.
      const from = await middle(divider);
      await page.mouse.move(from, y);
      await page.mouse.down();
      await octave.screenshot(`resize-${name.split(" ")[1]}-held`);
      await page.mouse.move(grows > 0 ? 2 : 1330, y + 120, { steps: 3 });
      await expectWidth(divider, pane, min);
      await page.mouse.move(from + 24, y - 60, { steps: 3 });
      await page.mouse.up();
      await expectWidth(divider, pane, start + 24 * grows);
      await page.mouse.move(from + 90, y);
      await expectWidth(divider, pane, start + 24 * grows);

      await flick(page, from + 24, from - 16, y);
      await expectWidth(divider, pane, start - 16 * grows);
    });
  }

  await test.step("the widths are kept after a quick release", async () => {
    // The review keeps its width until the window reloads, and the others beyond that.
    await page.getByRole("button", { name: "Close review" }).click();
    await expect(page.locator(".right-pane")).toHaveCount(0);
    await review();
    await expectWidth(handle(page, "Resize review"), page.locator(".review-pane"), 766);
    await expectWidth(handle(page, "Resize files"), page.locator(".tree-pane"), 224);
    await page.reload();
    await diagnostics();
    await review();
    await expectWidth(handle(page, "Resize sidebar"), page.locator(".sidebar"), 230);
    await expectWidth(handle(page, "Resize files"), page.locator(".tree-pane"), 224);
  });

  await test.step("Project sidebar width", async () => {
    const divider = handle(page, "Project sidebar width");
    const pane = page.locator("#discussion-projects");
    const open = async () => {
      await page.keyboard.press("ControlOrMeta+n");
      await expectWidth(divider, pane, 176);
    };
    await open();
    for (const [name, value] of Object.entries({ "aria-valuemin": "156", "aria-valuemax": "280", "aria-valuetext": "176 pixels", "aria-controls": "discussion-projects", "aria-orientation": "vertical" })) await expect(divider).toHaveAttribute(name, value);
    expect(await reach(page, "Project sidebar width", 420)).toEqual([6, 5]);
    for (const [key, width] of [["ArrowRight", 184], ["ArrowLeft", 176], ["Home", 156], ["ArrowLeft", 156], ["End", 280], ["ArrowRight", 280], ["Enter", 176]] as const) {
      await divider.press(key);
      await expectWidth(divider, pane, width);
      await expect(divider).toHaveAttribute("aria-valuetext", `${width} pixels`);
    }
    const from = await middle(divider);
    // Grabbed beside its line, it does not jump there.
    await page.mouse.move(from + 4, 420);
    await page.mouse.down();
    await octave.screenshot("resize-projects-held");
    await page.mouse.move(from + 34, 300, { steps: 3 });
    await expectWidth(divider, pane, 206);
    await page.mouse.up();
    await flick(page, from + 30, from + 60, 420);
    await expectWidth(divider, pane, 236);
    await divider.dblclick();
    await expectWidth(divider, pane, 176);
    await divider.press("End");
    // It starts anew with each dialog.
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await open();
  });
  await octave.quit();
});

test("the discussion keeps its place while a divider moves", async ({ lab }) => {
  const octave = await lab.open("dividers-place", { scenario: "long-history" });
  const { page } = octave;
  await octave.row("OES", "Passenger types").click();
  await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await paneSettled(page);
  const thread = page.getByTestId("thread");
  await expect(thread.locator("article")).not.toHaveCount(0);
  /** The first turn in view and how far it is from the top. */
  const place = () =>
    thread.evaluate((element) => {
      const pane = element as unknown as Scrolled;
      const top = pane.getBoundingClientRect().top;
      const first = [...pane.querySelectorAll(".request")].map((request) => ({ text: request.textContent, top: Math.round(request.getBoundingClientRect().top - top) })).find((request) => request.top >= 0);
      return first!;
    });
  const divider = handle(page, "Resize Design Studio");
  const drag = async (distance: number, check: () => Promise<void>) => {
    const from = await middle(divider);
    const before = await now(divider);
    await page.mouse.move(from, 300);
    await page.mouse.down();
    await check();
    await page.mouse.move(from - distance, 300, { steps: 8 });
    await expect(divider).toHaveAttribute("aria-valuenow", String(before + distance));
    await check();
    await page.mouse.up();
    await check();
  };

  await test.step("at the end", async () => {
    const atEnd = () => expect.poll(() => thread.evaluate((element) => {
      const { scrollHeight, scrollTop, clientHeight } = element as unknown as Scrolled;
      return Math.round(scrollHeight - scrollTop - clientHeight);
    })).toBe(0);
    await atEnd();
    await drag(100, atEnd);
    await drag(-160, atEnd);
  });
  await test.step("further up", async () => {
    await thread.evaluate((element) => void ((element as unknown as Scrolled).scrollTop -= 1200));
    // The scroll event tells the place that is kept.
    await page.waitForTimeout(100);
    const { text, top } = await place();
    const stays = async () => {
      await expect.poll(async () => (await place()).text).toBe(text);
      expect(Math.abs((await place()).top - top)).toBeLessThanOrEqual(30);
    };
    await drag(100, stays);
    await drag(-160, stays);
    await octave.screenshot("resize-place");
  });
  await octave.quit();
});

test("the preview in the Studio keeps its size until the divider is released", async ({ lab }) => {
  const octave = await lab.open("dividers-preview");
  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await page.evaluate(async (discussionId) => {
    const { designs } = (globalThis as unknown as Window).octave;
    await designs.add({ revisionId: "design-sample", discussionId, title: "Sample", html: "<html><body style='background:#e8e8fd'><h1>Sample page</h1><p>Some words that wrap in a narrow pane, and stay on one line in a wide one.</p></body></html>", source: { kind: "paste" }, place: { type: "separate" } });
  }, fixtureIds.diagnostics);
  await page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await paneSettled(page);
  const frame = page.locator('iframe[title="Preview of A1"]');
  const area = page.locator(".studio .preview");
  await expect(frame).toBeVisible();
  const width = async (part: Locator) => (await part.boundingBox())!.width;
  const fits = () => expect.poll(async () => (await width(frame)) - (await width(area))).toBe(0);
  await fits();
  const divider = handle(page, "Resize Design Studio");

  for (const distance of [120, -200]) {
    const [from, start, pane] = [await middle(divider), await width(frame), await now(divider)];
    await page.mouse.move(from, 300);
    await page.mouse.down();
    await page.mouse.move(from - distance, 300, { steps: 6 });
    await expect(divider).toHaveAttribute("aria-valuenow", String(pane + distance));
    await expect.poll(() => width(area)).toBe(start + distance);
    // Long enough for the page to get a size that it should not get.
    await page.waitForTimeout(100);
    expect(await width(frame)).toBe(start);
    await octave.screenshot(`resize-studio-held-${distance > 0 ? "wider" : "narrower"}`);
    await page.mouse.up();
    await fits();
    expect(await width(frame)).toBe(start + distance);
  }
  await octave.screenshot("resize-studio-released");

  // Neither of these leaves the page behind.
  const from = await middle(divider);
  await flick(page, from, from - 60, 300);
  await fits();
  await divider.press("ArrowLeft");
  await fits();
  // The other divider beside the page counts as well.
  await flick(page, await middle(handle(page, "Resize sidebar")), 390, 300);
  await expect(handle(page, "Resize sidebar")).toHaveAttribute("aria-valuenow", "390");
  await fits();
  await octave.quit();
});
