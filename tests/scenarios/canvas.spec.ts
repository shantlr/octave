import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { expect, test, type Instance } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";
import { approvedState, branch, cards, openCard } from "../support/studio.ts";

type Window = { octave: OctaveBridge };

/** Words, files and the end. */
const designSteps = 3;

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const toggle = (octave: Instance) => octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true });
const preview = (octave: Instance, label: string) => octave.page.frameLocator(`iframe[title="Preview of ${label}"]`);
const canvas = (octave: Instance) => studio(octave).getByRole("group", { name: "Canvas" });
/** In the flow. The history has a card of its own for each design. */
const card = (octave: Instance, label: string) => canvas(octave).getByRole("article", { name: label, exact: true });
const inHistory = (octave: Instance, label: string) => canvas(octave).getByRole("article", { name: `${label} in the history`, exact: true });
const opened = (octave: Instance, label: string) => octave.page.getByRole("dialog", { name: `Preview of ${label}`, exact: true });
const frames = (octave: Instance) => canvas(octave).locator("iframe");
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!), [width, height]);
const page = (title: string) => `<!doctype html><html><head><title>${title}</title><style>body{margin:0;padding:60px;font:32px system-ui;background:#f2f0ff}</style></head><body><h1>${title}</h1><p>Some words</p></body></html>`;
const middleOf = async (locator: ReturnType<typeof card>) => {
  const { x, y, width, height } = (await locator.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
};

/** Where the canvas looks, once it no longer moves. */
async function camera(octave: Instance) {
  const read = () =>
    octave.page.evaluate<{ scale: number; x: number; y: number; isMoving: boolean }>(`(() => {
      const tree = document.querySelector(".canvas-tree");
      const { a, e, f } = new DOMMatrix(getComputedStyle(tree).transform);
      return { scale: a, x: e, y: f, isMoving: tree.getAnimations().length > 0 };
    })()`);
  await expect.poll(async () => (await read()).isMoving).toBe(false);
  const { scale, x, y } = await read();
  return { scale, x, y };
}

async function expectCamera(octave: Instance, expected: { scale: number; x: number; y: number }) {
  const now = await camera(octave);
  for (const key of ["scale", "x", "y"] as const) expect(now[key], key).toBeCloseTo(expected[key], key === "scale" ? 4 : 0);
}

async function expectInCanvas(octave: Instance, label: string, target = card(octave, label)) {
  await camera(octave);
  const [inner, outer] = [(await target.boundingBox())!, (await canvas(octave).boundingBox())!];
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
}

async function drag(octave: Instance, from: { x: number; y: number }, dx: number, dy: number) {
  const { mouse } = octave.page;
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move(from.x + dx, from.y + dy, { steps: 6 });
  await mouse.up();
}

async function pinch(octave: Instance, at: { x: number; y: number }, deltaY: number) {
  await octave.page.mouse.move(at.x, at.y);
  await octave.page.keyboard.down("Control");
  await octave.page.mouse.wheel(0, deltaY);
  await octave.page.keyboard.up("Control");
}

/** A picture is drawn a moment after its card. */
async function picture(octave: Instance, name: string) {
  await camera(octave);
  for (const frame of await frames(octave).all()) await expect(frame.contentFrame().getByRole("heading", { includeHidden: true })).toBeAttached();
  await octave.page.waitForTimeout(250);
  await octave.screenshot(name);
}

async function openDiscussion(octave: Instance, project: string, title: string) {
  await octave.row(project, title).click();
  await expect(octave.page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
}

async function send(octave: Instance, steps: number) {
  const count = await octave.page.locator(".bubble").count();
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble")).toHaveCount(count + 1);
  await octave.finishLatest(steps);
  await expect(octave.message).toHaveValue("");
}

/** Directions without an agent. Each `from` names the title that a direction comes from. */
async function seed(octave: Instance, discussionId: string, designs: { title: string; from?: string }[]) {
  await octave.page.evaluate(
    async ({ discussionId, designs }) => {
      const { octave } = globalThis as unknown as Window;
      for (const { title, from, html } of designs) {
        const place = from === undefined ? ({ type: "separate" } as const) : ({ type: "branch", baseId: `${discussionId}-${from}` } as const);
        await octave.designs.add({ revisionId: `${discussionId}-${title}`, discussionId, title, html, source: { kind: "paste" }, place });
      }
    },
    { discussionId, designs: designs.map((design) => ({ ...design, html: page(design.title) })) },
  );
}

test("three directions, an approval, a revision and a branch from the older one, and all of it survives a restart", async ({ lab }) => {
  const octave = await lab.open("canvas");
  const { page: window } = octave;
  await openDiscussion(octave, "Octave", "Agent diagnostics");
  await toggle(octave).click();

  await test.step("without a design, there is no canvas", async () => {
    await window.keyboard.press("v");
    await expect(studio(octave)).toContainText("No repository is needed");
    await expect(canvas(octave)).toHaveCount(0);
  });

  await inStudio(octave, "Ask for three directions").click();
  await send(octave, designSteps);
  // The overview after several designs is the canvas.
  await expect(cards(octave)).toHaveText([/A1/, /B1/, /C1/]);
  await openCard(octave, "A1");
  await inStudio(octave, "Approve A1").click();
  await expect(approvedState(octave)).toHaveText(/ is approved$/);
  await octave.message.fill("Change the mockup to warmer colors");
  await send(octave, designSteps);
  await inStudio(octave, "Go to A2, the newest").click();
  await expect(preview(octave, "A2").getByRole("heading")).toHaveText("Calm list, warmer");
  await octave.message.fill("Not sent yet");

  const before = (await workspace(octave)).designs;
  const idOf = (designs: typeof before, position: number, number: number) => {
    const direction = designs.directions.find((one) => one.discussionId === fixtureIds.diagnostics && one.position === position)!;
    return designs.revisions.find((one) => one.directionId === direction.id && one.number === number)!.id;
  };

  await test.step("the approved design stands in the flow, and its history has every revision", async () => {
    await inStudio(octave, "Canvas").click();
    await expect(cards(octave)).toHaveText([/A1.*Approved/, /B1/, /C1/]);
    // Nobody put these in a sequence, so no arrow says that one leads to another.
    await expect(canvas(octave).locator(".flow-link")).toHaveCount(0);
    await inStudio(octave, "Show designs of A1").click();
    await expect(cards(octave)).toHaveText([/A1.*Approved/, /A2.*Try A2 in flow/, /A1.*In flow/, /B1/, /C1/]);
    await expect(inStudio(octave, "Open A2, Calm list, warmer")).toHaveAttribute("aria-current", "true");
    await expect(inStudio(octave, "Open A1, Calm list, approved").first()).toHaveAttribute("aria-current", "false");
    await expect(card(octave, "A1").frameLocator("iframe").locator("h1")).toHaveText("Calm list");
    await expect(inHistory(octave, "A2").frameLocator("iframe").locator("h1")).toHaveText("Calm list, warmer");
    await picture(octave, "70-canvas");
  });

  await test.step("looking around changes nothing", async () => {
    await drag(octave, await middleOf(card(octave, "A1").locator(".thumbnail")), 20, 10);
    expect((await workspace(octave)).designs).toEqual(before);
    // A2 is still what the next change starts from.
    await window.keyboard.press("v");
    await expect(preview(octave, "A2").getByRole("heading")).toHaveText("Calm list, warmer");
    await window.keyboard.press("v");
    await expect(cards(octave)).toHaveCount(5);
  });

  await test.step("a branch starts from exactly that revision, and stays out of the flow", async () => {
    await branch(octave, "A1");
    await expect(cards(octave)).toHaveCount(6);
    await expect(canvas(octave)).toContainText("Alternative from A1");
    await expect(inHistory(octave, "D1").frameLocator("iframe").locator("h1")).toHaveText("Calm list");
    await expectInCanvas(octave, "D1", inHistory(octave, "D1"));
    await expect(inStudio(octave, "Open D1, Calm list")).toHaveAttribute("aria-current", "true");
    // Below its source, and A2 is still there.
    const [source, copy] = [(await card(octave, "A1").boundingBox())!, (await inHistory(octave, "D1").boundingBox())!];
    expect(copy.x > source.x && copy.x < source.x + source.width && copy.y > source.y + source.height).toBe(true);
    await expect(inStudio(octave, "Open A2, Calm list, warmer")).toBeVisible();
    await expect(card(octave, "A1")).toContainText("Approved");
    await expect(octave.message).toHaveValue("Not sent yet");
    await picture(octave, "71-canvas-branch");
  });

  await test.step("the approved card opens exactly that revision, and V leads back", async () => {
    await openCard(octave, "A1");
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("Calm list");
    await expect(approvedState(octave)).toHaveText(/ is approved$/);
    await window.keyboard.press("v");
    await expect(cards(octave)).toHaveCount(6);
  });

  const after = (await workspace(octave)).designs;
  const read = (one: Instance, id: string) => one.page.evaluate((revisionId) => (globalThis as unknown as Window).octave.designs.get(revisionId), id);
  const [a1, a2, d1] = [idOf(after, 0, 1), idOf(after, 0, 2), idOf(after, 3, 1)];
  expect([a1, a2]).toEqual([idOf(before, 0, 1), idOf(before, 0, 2)]);
  expect(after.approvals).toEqual(before.approvals);
  expect(after.revisions).toHaveLength(before.revisions.length + 1);
  expect(after.revisions.find(({ id }) => id === d1)).toMatchObject({ parentId: a1, number: 1 });
  await octave.quit();

  const again = await lab.open("canvas");
  await openDiscussion(again, "Octave", "Agent diagnostics");
  await expect(again.message).toHaveValue("Not sent yet");
  expect((await workspace(again)).designs).toEqual(after);
  const [source, newer, copy] = [await read(again, a1), await read(again, a2), await read(again, d1)];
  expect(source).toMatchObject({ status: "loaded", design: { id: a1, label: "A1", isApproved: true } });
  expect(newer).toMatchObject({ status: "loaded", design: { id: a2, label: "A2", isApproved: false } });
  expect(copy).toMatchObject({ status: "loaded", design: { id: d1, label: "D1", isApproved: false, parentId: a1, html: source.status === "loaded" && source.design.html } });
  await toggle(again).click();
  await expect(cards(again)).toHaveCount(3);
  await inStudio(again, "Show history").click();
  await expect(inHistory(again, "D1")).toBeVisible();
  await expect(canvas(again)).toContainText("Alternative from A1");
  await expect(inStudio(again, "Open A1, Calm list, approved").first()).toBeVisible();
  await again.quit();
});

test("the hand moves the canvas and opens a card, and the canvas is where it was left", async ({ lab }) => {
  const octave = await lab.open("gestures");
  const { page: window } = octave;
  await openDiscussion(octave, "OES", "Passenger types");
  await seed(octave, (await workspace(octave)).discussions.find(({ title }) => title === "Passenger types")!.id, [{ title: "Other one" }, { title: "Other two" }]);
  await openDiscussion(octave, "Octave", "Agent diagnostics");
  await seed(octave, fixtureIds.diagnostics, [{ title: "One" }, { title: "Two" }, { title: "Three" }, { title: "Four", from: "One" }]);
  await octave.message.fill("Half a thought");
  await toggle(octave).click();
  await paneSettled(window);
  await expect(cards(octave)).toHaveCount(3);
  // All three in sight, whatever the size of the window.
  await window.keyboard.press("0");

  await test.step("a drag over a thumbnail moves the canvas one to one and opens nothing", async () => {
    const before = await camera(octave);
    await expect(card(octave, "A1").frameLocator("iframe").locator("h1")).toHaveText("One");
    await drag(octave, await middleOf(card(octave, "A1").locator(".thumbnail")), 90, 50);
    await expectCamera(octave, { ...before, x: before.x + 90, y: before.y + 50 });
    // From one card to another, and from the space between them.
    await drag(octave, await middleOf(card(octave, "B1").locator(".thumbnail")), -60, 0);
    const [area, first] = [(await canvas(octave).boundingBox())!, (await card(octave, "B1").boundingBox())!];
    await drag(octave, { x: area.x + 10, y: first.y }, 0, -30);
    await expectCamera(octave, { ...before, x: before.x + 30, y: before.y + 20 });
    await expect(canvas(octave)).toBeVisible();
    // A drag that begins on a control is no press either.
    await drag(octave, await middleOf(inStudio(octave, "Approve B1")), 40, 0);
    await window.waitForTimeout(200);
    expect((await workspace(octave)).designs.approvals).toEqual([]);
    await expect(window.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("a hand that shakes a little still clicks", async () => {
    const before = await camera(octave);
    await drag(octave, await middleOf(card(octave, "A1").locator(".thumbnail")), 3, 2);
    await expect(preview(octave, "A1").getByRole("heading")).toHaveText("One");
    await window.keyboard.press("Escape");
    await expect(opened(octave, "A1")).toHaveCount(0);
    await expectCamera(octave, before);
  });

  await test.step("a pinch keeps what is under the pointer, over a thumbnail as well", async () => {
    const thumbnail = card(octave, "B1").locator(".thumbnail");
    const at = await middleOf(thumbnail);
    const before = await camera(octave);
    for (const delta of [-25, -25, 30]) {
      await pinch(octave, at, delta);
      await expect.poll(async () => (await camera(octave)).scale).not.toBe(before.scale);
      const now = await middleOf(thumbnail);
      // Boxes are rounded to parts of a pixel.
      expect(Math.hypot(now.x - at.x, now.y - at.y)).toBeLessThan(1);
    }
    expect((await camera(octave)).scale).toBeCloseTo(before.scale * Math.exp(0.2), 3);
    // The page around it does not zoom.
    expect(await window.evaluate("visualViewport.scale")).toBe(1);
  });

  await test.step("two fingers move it without a click, and the buttons and keys zoom around the middle", async () => {
    const before = await camera(octave);
    await window.mouse.wheel(30, 40);
    await expect.poll(async () => (await camera(octave)).y).toBeCloseTo(before.y - 40, 0);
    await expectCamera(octave, { ...before, x: before.x - 30, y: before.y - 40 });
    await window.keyboard.press("+");
    await expect.poll(async () => (await camera(octave)).scale).toBeCloseTo(before.scale * 1.2, 4);
    await inStudio(octave, "Zoom out").click();
    await expectCamera(octave, { ...before, x: before.x - 30, y: before.y - 40 });
    await window.keyboard.press("-");
    await expect.poll(async () => (await camera(octave)).scale).toBeCloseTo(before.scale / 1.2, 4);
    await window.keyboard.press("0");
    for (const label of ["A1", "B1", "C1"]) await expectInCanvas(octave, label);
  });

  await pinch(octave, await middleOf(card(octave, "C1")), -30);
  const left = await camera(octave);
  await openCard(octave, "C1");

  await test.step("a preview, the other pane and another discussion do not change where it looks", async () => {
    await expect(preview(octave, "C1").getByRole("heading")).toHaveText("Three");
    await window.keyboard.press("v");
    await expectCamera(octave, left);
    await toggle(octave).click();
    await expect(studio(octave)).toHaveCount(0);
    await toggle(octave).click();
    await expectCamera(octave, left);

    await openDiscussion(octave, "OES", "Passenger types");
    await expect(studio(octave)).toHaveCount(0);
    await toggle(octave).click();
    await expect(cards(octave)).toHaveCount(2);
    await expect(canvas(octave)).not.toContainText("One");
    await drag(octave, await middleOf(card(octave, "A1").locator(".thumbnail")), 25, 25);

    await openDiscussion(octave, "Octave", "Agent diagnostics");
    await expect(cards(octave)).toHaveCount(3);
    await expectCamera(octave, left);
    await expect(octave.message).toHaveValue("Half a thought");
  });

  await test.step("keys stay with whoever is typing, with an open dialog and with a preview", async () => {
    await octave.message.click();
    await window.keyboard.type(" v0+-");
    await expect(octave.message).toHaveValue("Half a thought v0+-");
    await expectCamera(octave, left);
    // Pressed on the canvas while an input method is at work.
    await window.evaluate("document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', isComposing: true, bubbles: true }))");
    await window.keyboard.press("ControlOrMeta+0");
    await expectCamera(octave, left);
    // Any dialog that leaves the canvas open behind it.
    await window.getByRole("button", { name: "Discussion menu" }).click();
    await window.getByRole("button", { name: "Decisions & brief history" }).click();
    await expect(window.getByRole("dialog")).toBeVisible();
    await window.getByRole("dialog").getByRole("button", { name: "Close" }).focus();
    await window.keyboard.press("v");
    await window.keyboard.press("0");
    await window.keyboard.press("Escape");
    await expect(window.getByRole("dialog")).toHaveCount(0);
    await expectCamera(octave, left);

    await openCard(octave, "C1");
    await preview(octave, "C1").getByRole("heading").click();
    await expect.poll(() => window.evaluate("document.activeElement.tagName")).toBe("IFRAME");
    await window.keyboard.press("v");
    // Chromium can hand such a key to the window as well.
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.sendInputEvent({ type: "keyDown", keyCode: "v" }));
    await window.waitForTimeout(200);
    await expect(preview(octave, "C1").getByRole("heading")).toBeVisible();
    await inStudio(octave, "More actions").click();
    await window.keyboard.press("v");
    await expect(preview(octave, "C1").getByRole("heading")).toBeVisible();
    await window.keyboard.press("Escape");
    await inStudio(octave, "Canvas").click();
  });

  await test.step("the canvas is where another design starts as well", async () => {
    await inStudio(octave, "Add a design").click();
    await inStudio(octave, "Ask for three directions").click();
    await expect(octave.message).toHaveValue(/^Half a thought v0\+-\n\nCreate three clearly different directions/);
    await inStudio(octave, "Add a design").click();
    await inStudio(octave, "Paste HTML…").click();
    await expect(studio(octave).getByRole("textbox", { name: "HTML" })).toBeFocused();
    await window.keyboard.press("v");
    await expect(studio(octave).getByRole("textbox", { name: "HTML" })).toHaveValue("v");
    await inStudio(octave, "Cancel").click();
    await expect(cards(octave)).toHaveCount(3);
  });
  await octave.quit();
});

test("the keyboard reaches every card, and the focus follows a branch", async ({ lab }) => {
  const octave = await lab.open("keyboard");
  const { page: window } = octave;
  await openDiscussion(octave, "Octave", "Agent diagnostics");
  await seed(octave, fixtureIds.diagnostics, [{ title: "One" }, { title: "Two" }, { title: "Three" }]);
  await toggle(octave).click();
  await window.keyboard.press("0");
  await camera(octave);
  await window.keyboard.press("v");
  await inStudio(octave, "Canvas").focus();
  await window.keyboard.press("Enter");
  // The newest one is current until something is chosen.
  await expect(inStudio(octave, "Open C1, Three")).toBeFocused();
  for (let step = 0; step < 8; step += 1) await window.keyboard.press("+");
  await inStudio(octave, "Open A1, One").focus();
  await expectInCanvas(octave, "A1");
  // What is out of sight comes in, and the page itself never scrolls.
  for (const name of ["Approve A1", "Set aside A1", "Arrange B1", "Open B1, Two"]) {
    await window.keyboard.press("Tab");
    await expect(inStudio(octave, name)).toBeFocused();
  }
  await expectInCanvas(octave, "B1");
  expect(await window.evaluate("[document.querySelector('.canvas').scrollLeft, document.querySelector('.canvas').scrollTop]")).toEqual([0, 0]);

  await window.keyboard.press("Enter");
  await expect(preview(octave, "B1").getByRole("heading")).toHaveText("Two");
  await window.keyboard.press("Escape");
  await expect(inStudio(octave, "Open B1, Two")).toBeFocused();
  await window.keyboard.press("v");
  await expect(inStudio(octave, "Canvas")).toBeFocused();
  await window.keyboard.press("v");
  await expect(inStudio(octave, "Open B1, Two")).toBeFocused();

  await inStudio(octave, "Arrange B1").focus();
  await window.keyboard.press("Enter");
  await inStudio(octave, "Branch B1").focus();
  await window.keyboard.press("Enter");
  await expect(inStudio(octave, "Open D1, Two")).toBeFocused();
  await expectInCanvas(octave, "D1", inHistory(octave, "D1"));
  await octave.screenshot("72-canvas-keyboard");

  await test.step("a branch that is not saved says so, and leaves the canvas alone", async () => {
    await octave.app.evaluate(({ ipcMain }) => {
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", (event, input) => (input.type === "design.branch" ? Promise.reject(new Error("Failed")) : original(event, input)));
    });
    await inStudio(octave, "Fit all").click();
    const before = await camera(octave);
    await branch(octave, "B1");
    await expect(studio(octave).getByRole("alert")).toHaveText("The new direction was not saved. Try again.");
    await expect(cards(octave)).toHaveCount(5);
    await expectCamera(octave, before);
  });
  await octave.quit();
});

test("many directions stay light, and a narrow pane keeps what someone looks at", async ({ lab }) => {
  const octave = await lab.open("many");
  const { page: window } = octave;
  await openDiscussion(octave, "Octave", "Agent diagnostics");
  const roots = Array.from({ length: 36 }, (_, index) => ({ title: `Root ${index + 1}` }));
  await seed(octave, fixtureIds.diagnostics, [...roots, { title: "Child 1", from: "Root 2" }, { title: "Child 2", from: "Root 2" }, { title: "Grandchild", from: "Child 1" }, { title: "Child 3", from: "Root 30" }]);
  await toggle(octave).click();
  await expect(cards(octave)).toHaveCount(36);

  await test.step("only cards in sight have a page, and never more than 24", async () => {
    await expect.poll(() => frames(octave).count()).toBeGreaterThan(0);
    expect(await frames(octave).count()).toBeLessThan(20);
    for (const frame of await frames(octave).all()) {
      await expect(frame).toHaveAttribute("sandbox", "");
      await expect(frame).toHaveAttribute("tabindex", "-1");
    }
    await window.keyboard.press("0");
    await camera(octave);
    for (const label of ["A1", "F1", "AJ1"]) await expectInCanvas(octave, label);
    await expect(frames(octave)).toHaveCount(24);
    await picture(octave, "73-canvas-many");
  });

  await test.step("a pinch goes to one card, and only what is around it keeps a page", async () => {
    for (let step = 0; step < 12 && (await camera(octave)).scale < 0.75; step += 1) await pinch(octave, await middleOf(card(octave, "AJ1")), -40);
    await expect(card(octave, "AJ1").frameLocator("iframe").locator("h1")).toHaveText("Root 36");
    await expect.poll(() => frames(octave).count()).toBeLessThan(20);
  });

  await test.step("the divider and the window change the edges and not the middle", async () => {
    const offset = async () => {
      const [at, area] = [await middleOf(card(octave, "AJ1")), await middleOf(canvas(octave))];
      return { x: at.x - area.x, y: at.y - area.y };
    };
    const [before, scale] = [await offset(), (await camera(octave)).scale];
    // Both boxes can be read in the moment between a new size and the canvas that follows it, before anything is drawn.
    const same = async () => {
      await expect.poll(async () => { const now = await offset(); return Math.max(Math.abs(now.x - before.x), Math.abs(now.y - before.y)); }).toBeLessThanOrEqual(1);
      expect((await camera(octave)).scale).toBe(scale);
    };
    const divider = window.getByRole("separator", { name: "Resize Design Studio" });
    const from = await middleOf(divider);
    // To the right is over the canvas, which must not take the pointer.
    await drag(octave, from, 150, 0);
    await expect.poll(async () => (await canvas(octave).boundingBox())!.width).toBeLessThan(500);
    await same();
    await resize(octave, 760, 480);
    await expect.poll(() => window.evaluate("innerWidth")).toBe(760);
    await same();
    await picture(octave, "74-canvas-small");
  });

  await test.step("everything stays in reach at 760 × 480 and in the narrowest pane", async () => {
    const fits = async (names: (string | RegExp)[]) => {
      // The root hides what sticks out, but a click or the focus can still scroll to it.
      expect(await window.evaluate("[document.documentElement, document.body, document.querySelector('#root')].every((area) => area.scrollWidth <= innerWidth && area.scrollHeight <= innerHeight && area.scrollLeft === 0)")).toBe(true);
      const edge = (await studio(octave).boundingBox())!;
      for (const name of names) {
        const box = (await inStudio(octave, name).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(edge.x);
        expect(box.x + box.width).toBeLessThanOrEqual(edge.x + edge.width);
      }
    };
    const isAllInReach = async () => {
      for (const control of [octave.message, inStudio(octave, /^Handoff · /), inStudio(octave, /^Fit all/), inStudio(octave, "Zoom in"), inStudio(octave, "Zoom out"), inStudio(octave, "Preview"), inStudio(octave, "Close Design Studio")]) await expect(control).toBeInViewport({ ratio: 1 });
      await fits([/^Fit all/, /^Handoff · /, "Show history", "Zoom in", "Add a design", "Preview", "Close Design Studio"]);
    };
    await isAllInReach();
    await window.keyboard.press("0");
    await picture(octave, "75-canvas-small-all");
    await resize(octave, 840, 480);
    const divider = window.getByRole("separator", { name: "Resize Design Studio" });
    await drag(octave, await middleOf(divider), 400, 0);
    await expect.poll(async () => (await studio(octave).boundingBox())!.width).toBeCloseTo(280, 0);
    await isAllInReach();
    await picture(octave, "76-canvas-narrowest");
    await window.keyboard.press("v");
    await expect(preview(octave, "AN1").getByRole("heading")).toHaveText("Child 3");
    await fits(["Canvas", "Close Design Studio", "Preview width, Auto", "AN1", "Approve AN1"]);
    await octave.screenshot("77-preview-narrowest");
    await drag(octave, await middleOf(divider), -400, 0);
    await expect.poll(async () => (await studio(octave).boundingBox())!.width).toBeGreaterThan(400);
    await fits(["Canvas", "Close Design Studio", "Preview width, Auto", "AN1", "Approve AN1"]);
    await octave.screenshot("78-preview-small");
  });
  await octave.quit();
});

test("the canvas follows a choice, a held key acts once, and a slow branch does not take over", async ({ lab }) => {
  const octave = await lab.open("choices");
  const { page: window } = octave;
  await openDiscussion(octave, "Octave", "Agent diagnostics");
  await seed(octave, fixtureIds.diagnostics, [{ title: "One" }, { title: "Two" }]);
  await window.evaluate(
    ({ discussionId, html }) => (globalThis as unknown as Window).octave.designs.add({ revisionId: "one-again", discussionId, title: "One again", html, source: { kind: "paste" }, place: { type: "iterate", baseId: `${discussionId}-One` } }),
    { discussionId: fixtureIds.diagnostics, html: page("One again") },
  );
  await toggle(octave).click();

  await test.step("the canvas marks what was chosen in the preview", async () => {
    await inStudio(octave, "Show history").click();
    await inStudio(octave, "Fit all").click();
    await camera(octave);
    await openCard(octave, "A1");
    await inStudio(octave, "Go to A2, the newest").click();
    await window.keyboard.press("v");
    await expect(inStudio(octave, "Open A2, One again").first()).toHaveAttribute("aria-current", "true");
    await expect(inStudio(octave, "Open A1, One")).toHaveAttribute("aria-current", "false");
  });

  await test.step("a held Enter opens the canvas and makes one branch, and goes no further", async () => {
    const hold = async () => {
      for (let press = 0; press < 12; press += 1) {
        await window.keyboard.down("Enter");
        await window.waitForTimeout(30);
      }
      await window.keyboard.up("Enter");
    };
    await window.keyboard.press("v");
    await inStudio(octave, "Canvas").focus();
    await hold();
    await expect(cards(octave)).toHaveText([/A2/, /A2.*In flow/, /A1/, /B1/]);
    await expect(window.getByRole("dialog")).toHaveCount(0);
    await inStudio(octave, "Fit all").click();
    await camera(octave);
    await inStudio(octave, "Arrange B1").click();
    await inStudio(octave, "Branch B1").focus();
    await hold();
    await expect(inStudio(octave, "Open C1, Two")).toBeFocused();
    await expect(cards(octave)).toHaveCount(6);
  });

  await test.step("a preview that was opened meanwhile stays", async () => {
    await octave.app.evaluate(({ ipcMain }) => {
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", async (event, input) => {
        const result = await original(event, input);
        if (input.type === "design.branch") await new Promise((resolve) => setTimeout(resolve, 600));
        return result;
      });
    });
    await window.keyboard.press("0");
    await camera(octave);
    await branch(octave, "A2");
    await openCard(octave, "B1");
    await expect(preview(octave, "B1").getByRole("heading")).toHaveText("Two");
    await window.waitForTimeout(900);
    await expect(inStudio(octave, "Approve B1")).toBeVisible();
    await window.keyboard.press("v");
    await expect(inHistory(octave, "D1")).toBeVisible();
    await expect(canvas(octave)).toContainText("Alternative from A2");
  });
  await octave.quit();
});
