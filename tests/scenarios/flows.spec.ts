import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Locator } from "@playwright/test";
import { flowPages, studioFolder, writePages } from "../support/flow-pages.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";
import { arrange, branch } from "../support/studio.ts";

type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const canvas = (octave: Instance) => studio(octave).getByRole("group", { name: "Canvas" });
const flow = (octave: Instance, name: string) => canvas(octave).getByRole("region", { name, exact: true });
const steps = (octave: Instance, name: string) => flow(octave, name).getByRole("list", { name: `Screens of ${name}` }).locator(":scope > li");
const card = (scope: Locator, label: string) => scope.getByRole("article", { name: label, exact: true });
const link = (scope: Locator, action: string) => scope.getByRole("group", { name: `${action} transition` });
const dialog = (octave: Instance, name: string) => octave.page.getByRole("dialog", { name, exact: true });
const run = "Run an Octie";
const schedule = "Change a schedule";

const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!), [width, height]);

async function openDiagnostics(octave: Instance) {
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(octave.page.getByRole("heading", { name: "Agent diagnostics", level: 1 })).toBeVisible();
}

const openStudio = (octave: Instance) => octave.page.getByRole("group", { name: "Beside the discussion" }).getByRole("button", { name: "Design Studio" }).click();

/** The pages of a reply, on a canvas of this width. */
async function openFlows(lab: Lab, profile: string, paneWidth: number, windowWidth = 1800) {
  const octave = await lab.open(profile);
  await resize(octave, windowWidth, 960);
  await octave.page.evaluate((width) => (globalThis as unknown as Window).octave.designs.savePaneWidth(width), paneWidth);
  await octave.page.reload();
  await openDiagnostics(octave);
  writePages(studioFolder(lab.root, profile), flowPages);
  await octave.message.fill("Show both journeys");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble")).toHaveCount(1);
  await octave.finishLatest(4);
  await expect.poll(async () => (await workspace(octave)).designs.revisions.length).toBe(flowPages.length);
  if (!(await studio(octave).count())) await openStudio(octave);
  if (await inStudio(octave, "Canvas").count()) await inStudio(octave, "Canvas").click();
  await expect(canvas(octave)).toBeVisible();
  await paneSettled(octave.page);
  return octave;
}

async function settled(octave: Instance) {
  await expect.poll(() => octave.page.evaluate("document.querySelector('.canvas-tree').getAnimations().length")).toBe(0);
}

/** A picture is drawn a moment after its card. */
async function picture(octave: Instance, name: string) {
  await settled(octave);
  await octave.page.mouse.move(5, 5);
  await octave.page.waitForTimeout(400);
  await octave.screenshot(name);
}

/** The designs in a flow, in its order. */
const namesOf = (octave: Instance, name: string) => steps(octave, name).evaluateAll((items) => items.map((item) => item.querySelector(":scope > article")!.getAttribute("aria-label")));
const boxOf = async (target: Locator) => (await target.boundingBox())!;

/** The arrow has to begin at the edge of one card and end at the edge of the next, beside both pictures. */
async function expectConnected(octave: Instance, name: string, from: string, action: string, to: string) {
  const lane = flow(octave, name);
  const [first, arrow, second, scale] = [await boxOf(card(lane, from)), await boxOf(link(lane, action)), await boxOf(card(lane, to)), await scaleOf(octave)];
  expect(arrow.x).toBeCloseTo(first.x + first.width, 0);
  expect(arrow.x + arrow.width).toBeCloseTo(second.x, 0);
  expect(arrow.width).toBeCloseTo(145 * scale, 0);
  for (const label of [from, to]) {
    const thumbnail = await boxOf(card(lane, label).locator(".thumbnail").first());
    const middle = arrow.y + arrow.height / 2;
    expect(middle).toBeGreaterThan(thumbnail.y);
    expect(middle).toBeLessThan(thumbnail.y + thumbnail.height);
  }
}

const scaleOf = (octave: Instance) => octave.page.evaluate<number>("new DOMMatrix(getComputedStyle(document.querySelector('.canvas-tree')).transform).a");
/** Every part of the canvas, to see that all of them move as one. */
const parts = (octave: Instance) =>
  octave.page.evaluate<{ x: number; y: number; width: number }[]>("[...document.querySelectorAll('.canvas-tree :is(.flow-head, .step-heading, .canvas-card, .thumbnail, .flow-link, .history-line, .history-relation, .flow-divider)')].map((part) => { const { x, y, width } = part.getBoundingClientRect(); return { x, y, width }; })");

test("two flows stand on one canvas, and match the approved design in a wide and a narrow pane", async ({ lab }) => {
  const octave = await openFlows(lab, "wide", 1200);
  await expect(steps(octave, run)).toHaveCount(3);
  await expect(steps(octave, schedule)).toHaveCount(3);
  await inStudio(octave, "Approve A2").click();

  await test.step("one approval of a shared screen shows in both flows, and each flow keeps its transition", async () => {
    await flow(octave, run).getByRole("button", { name: "Approve B1" }).click();
    for (const name of [run, schedule]) {
      await expect(card(flow(octave, name), "B1").getByRole("button", { name: "B1 approved, remove from Handoff" })).toHaveText("✓ Approved");
      await expect(card(flow(octave, name), "B1")).toContainText("In both flows");
    }
    await expect(link(flow(octave, run), "Open run")).toHaveText("Open runThe transcript opens for that run.");
    await expect(link(flow(octave, schedule), "Edit schedule")).toHaveText("Edit scheduleSchedule settings open for this Octie.");
    expect((await workspace(octave)).designs.approvals).toHaveLength(2);
  });
  await inStudio(octave, "Approve F1").click();
  await expect(inStudio(octave, "Handoff · 3 of 5 screens ↗")).toBeVisible();
  await expect(canvas(octave).locator("iframe")).toHaveCount(6);
  await expect(studio(octave).locator(".studio-flows")).toHaveCount(0);
  await picture(octave, "flows-wide");
  await inStudio(octave, "Show designs of A2").click();
  await inStudio(octave, "Fit all").click();
  await picture(octave, "flows-wide-history");

  await test.step("the handoff preview counts a shared screen once and names what is missing", async () => {
    await inStudio(octave, "Handoff · 3 of 5 screens ↗").click();
    const review = dialog(octave, "Handoff preview");
    await expect(review).toContainText("3 of 5 screens included. Shared screens count once.");
    await expect(review.getByRole("button", { name: "✓ B1 · Shared ↗" })).toHaveCount(2);
    await expect(review.getByText("No approved mockup")).toHaveCount(2);
    await octave.page.waitForTimeout(400);
    await octave.screenshot("flows-handoff-preview");
    await review.getByRole("button", { name: "✓ A2 ↗" }).click();
    await expect(dialog(octave, "Preview of A2")).toContainText("1 / 3 · Original editor · A2");
    await expect(octave.page.frameLocator('iframe[title="Preview of A2"]').getByText("Idea reflections")).toBeVisible();
    await octave.page.waitForTimeout(400);
    await octave.screenshot("flows-step-preview");
  });

  await test.step("the preview goes on through the flow", async () => {
    await dialog(octave, "Preview of A2").getByRole("button", { name: "Run now →" }).click();
    await dialog(octave, "Preview of B1").getByRole("button", { name: "Open run →" }).click();
    await dialog(octave, "Preview of D1").getByRole("button", { name: "← Back" }).click();
    await dialog(octave, "Preview of B1").getByRole("button", { name: "Close" }).click();
    await expect(octave.page.getByRole("dialog")).toHaveCount(0);
  });

  await inStudio(octave, "Hide history").click();
  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.designs.savePaneWidth(420));
  await octave.page.reload();
  await openDiagnostics(octave);
  await openStudio(octave);
  await paneSettled(octave.page);
  await test.step("direction stays selected across resizes and both layouts fit a narrow pane", async () => {
    await expect(inStudio(octave, "→ Horizontal")).toHaveAttribute("aria-pressed", "true");
    await expectConnected(octave, run, "A2", "Run now", "B1");
    await picture(octave, "flows-horizontal");
    const { mouse } = octave.page;
    const setWidth = async (width: number) => {
      const divider = await boxOf(octave.page.getByRole("separator", { name: "Resize Design Studio" }));
      await mouse.move(divider.x + divider.width / 2, divider.y + 40);
      await mouse.down();
      await mouse.move(divider.x + divider.width / 2 + (await boxOf(canvas(octave))).width - width, divider.y + 40, { steps: 8 });
      await mouse.up();
      await expect.poll(async () => Math.abs((await boxOf(canvas(octave))).width - width)).toBeLessThan(5);
    };
    for (const width of [1000, 420]) {
      await setWidth(width);
      await expectConnected(octave, run, "A2", "Run now", "B1");
      await expectConnected(octave, run, "B1", "Open run", "D1");
    }
    const area = await boxOf(canvas(octave));
    await mouse.move(area.x + 300, area.y + 10);
    await mouse.down();
    await mouse.move(area.x, area.y + 10, { steps: 6 });
    await mouse.up();
    await expect(card(flow(octave, run), "D1")).toBeInViewport({ ratio: 0.999 });
    await inStudio(octave, "Fit all").click();
    await settled(octave);
    for (const item of await canvas(octave).getByRole("article").all()) await expect(item).toBeInViewport({ ratio: 0.999 });
    await picture(octave, "flows-horizontal-fit");
    await inStudio(octave, "↓ Vertical").click();
    const lane = flow(octave, run);
    const [first, arrow, heading, second] = [await boxOf(card(lane, "A2")), await boxOf(link(lane, "Run now")), await boxOf(lane.locator(".step-heading").nth(1)), await boxOf(card(lane, "B1"))];
    expect(arrow.y).toBeCloseTo(first.y + first.height, 0);
    expect(arrow.y + arrow.height).toBeCloseTo(heading.y, 0);
    expect(second.x).toBeCloseTo(first.x, 0);
    await picture(octave, "flows-narrow");
    await inStudio(octave, "Show history").click();
    await picture(octave, "flows-narrow-history");
    await inStudio(octave, "Fit all").click();
    await settled(octave);
    for (const item of await canvas(octave).getByRole("article").all()) await expect(item).toBeInViewport({ ratio: 0.999 });
    await picture(octave, "flows-vertical-fit");
    for (const width of [1000, 420]) {
      await setWidth(width);
      expect((await boxOf(card(lane, "B1"))).x).toBeCloseTo((await boxOf(card(lane, "A2"))).x, 0);
      await expect(link(lane, "Open run")).toHaveText("Open runThe transcript opens for that run.");
    }
    await inStudio(octave, "→ Horizontal").click();
    await expectConnected(octave, run, "A2", "Run now", "B1");
  });
  await octave.quit();
});

test("connected thumbnails and their transitions stay aligned on one canvas after a pan, a zoom and Fit all", async ({ lab }) => {
  const octave = await openFlows(lab, "aligned", 1100);
  const { mouse, keyboard } = octave.page;
  const everyLink = async () => {
    await settled(octave);
    await expectConnected(octave, run, "A2", "Run now", "B1");
    await expectConnected(octave, run, "B1", "Open run", "D1");
    await expectConnected(octave, schedule, "B1", "Edit schedule", "E1");
    await expectConnected(octave, schedule, "E1", "Save schedule", "F1");
  };
  await inStudio(octave, "Show history").click();
  await everyLink();
  const [before, area] = [await parts(octave), await boxOf(canvas(octave))];

  await test.step("a drag moves everything by the same distance", async () => {
    const at = await boxOf(card(flow(octave, run), "B1").locator(".thumbnail"));
    await mouse.move(at.x + 40, at.y + 40);
    await mouse.down();
    await mouse.move(at.x + 130, at.y - 20, { steps: 6 });
    await mouse.up();
    const after = await parts(octave);
    expect(after).toHaveLength(before.length);
    after.forEach(({ x, y }, index) => {
      expect(x - before[index]!.x).toBeCloseTo(90, 0);
      expect(y - before[index]!.y).toBeCloseTo(-60, 0);
    });
    await expect(octave.page.getByRole("dialog")).toHaveCount(0);
    await everyLink();
  });

  await test.step("a zoom scales everything around the pointer", async () => {
    const [from, scale] = [await parts(octave), await scaleOf(octave)];
    const pointer = { x: area.x + 300, y: area.y + 200 };
    await mouse.move(pointer.x, pointer.y);
    await keyboard.down("Control");
    await mouse.wheel(0, 35);
    await keyboard.up("Control");
    await expect.poll(() => scaleOf(octave)).toBeLessThan(scale);
    const ratio = (await scaleOf(octave)) / scale;
    (await parts(octave)).forEach(({ x, y, width }, index) => {
      expect(x).toBeCloseTo(pointer.x + (from[index]!.x - pointer.x) * ratio, 0);
      expect(y).toBeCloseTo(pointer.y + (from[index]!.y - pointer.y) * ratio, 0);
      expect(width).toBeCloseTo(from[index]!.width * ratio, 0);
    });
    await everyLink();
    await picture(octave, "flows-moved");
  });

  await inStudio(octave, "Fit all").click();
  await everyLink();
  for (const { x, y, width } of await parts(octave)) expect([x >= area.x, x + width <= area.x + area.width, y >= area.y, y <= area.y + area.height]).toEqual([true, true, true, true]);
  await octave.quit();
});

test("an alternative can be looked at without a change, and only a choice puts it into the flow", async ({ lab }) => {
  const octave = await openFlows(lab, "history", 1100);
  const designs = async () => (await workspace(octave)).designs;
  const lane = flow(octave, run);
  await inStudio(octave, "Approve A2").click();
  await expect(card(lane, "A2").getByRole("button", { name: /^A2 approved/ })).toBeVisible();
  const first = await parts(octave);
  await inStudio(octave, "Show designs of A2").click();
  const history = lane.getByRole("list", { name: "Designs of Original editor" });
  await expect(history.getByRole("listitem")).toHaveText([/Alternative from A2.*C1.*Try C1 in flow/, /Revision of A1 · ✓ Approved.*✓ In flow/, /Earlier revision of A2.*Try A1 in flow/]);
  // The first flow has its heading, three steps and two arrows before anything of the history.
  const opened = await boxOf(card(lane, "A2"));
  expect(first.some(({ x, y }) => Math.abs(x - opened.x) < 1 && Math.abs(y - opened.y) < 1)).toBe(true);

  await test.step("a preview moves no card and changes no flow", async () => {
    const [before, places] = [await designs(), await parts(octave)];
    await history.getByRole("button", { name: "Open C1, Full-page editor" }).click();
    const preview = dialog(octave, "Preview of C1");
    await expect(preview.getByRole("button", { name: "Try C1 in flow" })).toBeVisible();
    await expect(preview.getByRole("button", { name: /^(Approve|Replace)/ })).toHaveCount(0);
    await octave.page.keyboard.press("Escape");
    await expect(octave.page.getByRole("dialog")).toHaveCount(0);
    await settled(octave);
    expect(await designs()).toEqual(before);
    expect(await parts(octave)).toEqual(places);
    await expect(steps(octave, run).first().getByRole("article").first()).toHaveAccessibleName("A2");
  });

  await test.step("a choice puts it into the flow, and the approval stays until it is replaced", async () => {
    await history.getByRole("button", { name: "Try C1 in flow" }).click();
    await expect(card(lane, "C1")).toBeVisible();
    await expect(history.getByRole("button", { name: "Try A2 in flow" })).toBeVisible();
    expect((await designs()).approvals.filter(({ ended }) => !ended)).toHaveLength(1);
    await expect(inStudio(octave, "Handoff · 1 of 5 screens ↗")).toBeVisible();
    await expectConnected(octave, run, "C1", "Run now", "B1");
    await picture(octave, "flows-try-alternative");
    await inStudio(octave, "Replace A2 with C1").click();
    await expect(inStudio(octave, "C1 approved, remove from Handoff")).toBeVisible();
    await expect(inStudio(octave, "Handoff · 1 of 5 screens ↗")).toBeVisible();
  });

  await test.step("a branch opens beneath its step and stays out of the flow", async () => {
    await inStudio(octave, "Hide designs of C1").click();
    await inStudio(octave, "Arrange D1").click();
    await octave.page.waitForTimeout(300);
    await octave.screenshot("flows-arrange");
    await octave.page.keyboard.press("Escape");
    await branch(octave, "D1");
    const branches = lane.getByRole("list", { name: "Designs of Run transcript" });
    await expect(branches.getByRole("listitem")).toHaveText([/Alternative from D1.*G1/, /✓ In flow/]);
    await expect(card(lane, "D1")).toBeVisible();
  });
  await octave.quit();
});

test("a focused flow keeps every choice, and the order and the groups survive a restart", async ({ lab }) => {
  const octave = await openFlows(lab, "arranged", 1100);
  await inStudio(octave, "Show designs of A2").click();
  await inStudio(octave, "Try C1 in flow").click();
  await flow(octave, run).getByRole("button", { name: "Approve B1" }).click();
  await expect(inStudio(octave, "Handoff · 1 of 5 screens ↗")).toBeVisible();

  await test.step("one flow by itself, and back", async () => {
    const before = (await workspace(octave)).designs;
    await inStudio(octave, "Fit all").click();
    await settled(octave);
    await inStudio(octave, `Focus ${schedule}`).click();
    await expect(flow(octave, run)).toHaveCount(0);
    await expect(card(flow(octave, schedule), "B1")).toContainText("✓ Approved");
    await expectConnected(octave, schedule, "B1", "Edit schedule", "E1");
    await picture(octave, "flows-focused");
    await studio(octave).getByRole("combobox", { name: "Focus flow" }).click();
    await octave.page.getByRole("option", { name: "All flows" }).click();
    await expect(card(flow(octave, run), "C1")).toBeVisible();
    await expect(card(flow(octave, run), "B1")).toContainText("✓ Approved");
    expect((await workspace(octave)).designs).toEqual(before);
  });

  await test.step("a step moves, and one design becomes a screen of its own", async () => {
    await arrange(octave, "D1", "Move D1 earlier");
    await expect.poll(() => namesOf(octave, run)).toEqual(["C1", "D1", "B1"]);
    await expect.poll(() => namesOf(octave, schedule)).toEqual(["B1", "E1", "F1"]);
    await flow(octave, run).getByRole("button", { name: "Open C1, Full-page editor" }).first().click();
    await dialog(octave, "Preview of C1").getByRole("button", { name: "Full preview ↗" }).click();
    await inStudio(octave, "More actions").click();
    await inStudio(octave, "Make C1 a separate screen").click();
    await inStudio(octave, "Canvas").click();
    await expect(inStudio(octave, "Handoff · 1 of 6 screens ↗")).toBeVisible();
    await expect.poll(async () => (await namesOf(octave, run)).toSorted()).toEqual(["A2", "B1", "C1", "D1"]);
  });
  const saved = (await workspace(octave)).designs;
  const arranged = [await namesOf(octave, run), await namesOf(octave, schedule)];
  await octave.quit();

  const again = await lab.open("arranged");
  await openDiagnostics(again);
  await openStudio(again);
  expect((await workspace(again)).designs).toEqual(saved);
  await expect.poll(async () => [await namesOf(again, run), await namesOf(again, schedule)]).toEqual(arranged);
  await expect(card(flow(again, run), "B1")).toContainText("✓ Approved");
  await expect(card(flow(again, schedule), "B1")).toContainText("✓ Approved");

  await test.step("the shared approval appears once in the handoff", async () => {
    await again.page.evaluate(async (id) => {
      const { octave: bridge } = globalThis as unknown as Window;
      const { briefs } = await bridge.getWorkspace();
      await bridge.saveBrief(id, { ...{ openQuestions: "", acceptanceChecks: "", ruledOut: "", parked: "", excludedDecisionIds: [], includedNoteIds: [], evidence: [], artifacts: [], agentVersion: 0 }, ...briefs[id], goal: "Run Octies." });
    }, fixtureIds.diagnostics);
    await again.page.reload();
    await openDiagnostics(again);
    await again.page.getByRole("button", { name: "Handoff", exact: true }).click();
    const handoff = dialog(again, "Handoff");
    await expect(handoff.getByRole("button", { name: /Approved mockup.*B1/ })).toHaveCount(1);
    await expect(handoff.getByRole("status", { name: "Goes to Implementation" })).toHaveText("Brief + 1 mockup");
    await expect(handoff.getByRole("region", { name: "Mockup inclusion" })).toHaveCount(0);
  });
  await again.quit();
});

test("the step preview fills the window up to its margin, and keeps its size from step to step", async ({ lab }) => {
  const octave = await openFlows(lab, "roomy", 1100);
  const { page } = octave;
  const fit = async (width: number, height: number) => {
    await octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!), [width, height]);
    await expect.poll(() => page.evaluate("[innerWidth, innerHeight]")).toEqual([width, height]);
  };
  await fit(1340, 812);
  await card(flow(octave, run), "A2").getByRole("button", { name: /^Open A2,/ }).click();
  const preview = page.locator("dialog.step-preview");
  const screen = preview.locator(".step-page");
  /** The dialog grows a little while it opens. */
  const still = () => expect.poll(() => preview.evaluate((element) => element.getAnimations().length)).toBe(0);
  const expectMargin = async (width: number, height: number, margin: number) => {
    await still();
    const box = await boxOf(preview);
    for (const [actual, expected] of [[box.x, margin], [box.y, margin], [width - box.x - box.width, margin], [height - box.y - box.height, margin]]) expect(actual).toBeCloseTo(expected!, 0);
  };
  const expectHeaderLine = async () => {
    const [full, close] = [await boxOf(preview.getByRole("button", { name: "Full preview ↗" })), await boxOf(preview.locator(".close"))];
    expect(close.y + close.height / 2).toBeCloseTo(full.y + full.height / 2, 0);
    expect(full.x + full.width).toBeLessThanOrEqual(close.x);
  };
  await still();
  await octave.screenshot("step-preview-1340");
  await expectHeaderLine();
  await expectMargin(1340, 812, 40);

  await test.step("the screen has more room than the 590 px dialog gave it, both ways", async () => {
    const { width, height } = await boxOf(screen);
    expect(width).toBeGreaterThan(554);
    expect(height).toBeGreaterThan(391);
  });

  await test.step("every step has the same size", async () => {
    const [outer, inner] = [await boxOf(preview), await boxOf(screen)];
    for (const [action, label] of [["Run now →", "B1"], ["Open run →", "D1"], ["← Back", "B1"], ["← Back", "A2"]] as const) {
      await preview.getByRole("button", { name: action }).click();
      await expect(dialog(octave, `Preview of ${label}`)).toBeVisible();
      expect([await boxOf(preview), await boxOf(screen)]).toEqual([outer, inner]);
    }
  });

  await test.step("a resize goes to the screen, and the header and the controls stay in view", async () => {
    // The last one is the smallest window that Octave allows.
    for (const [width, height, margin] of [[1800, 1000, 40], [900, 640, 34.56], [760, 480, 25.92]] as const) {
      await fit(width, height);
      await expectMargin(width, height, margin);
      const [outer, inner] = [await boxOf(preview), await boxOf(screen)];
      expect(inner.width).toBeCloseTo(outer.width - 36, 0);
      // Padding, header, controls and the space between them.
      expect(inner.height).toBeCloseTo(outer.height - 136, 0);
      for (const part of ["header", ".step-controls", ".close"]) await expect(preview.locator(part)).toBeInViewport({ ratio: 1 });
      expect(await preview.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
      const frame = page.locator('iframe[title="Preview of A2"]');
      await expect.poll(async () => Math.abs((await boxOf(frame)).height - inner.height)).toBeLessThan(1);
      await octave.screenshot(`step-preview-${width}`);
    }
  });

  await test.step("zoomed in, the header and the controls still have their place", async () => {
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1.5));
    await expect.poll(() => page.evaluate<number>("innerWidth")).toBeLessThan(510);
    await still();
    const box = await boxOf(preview);
    expect(box.x).toBeCloseTo(17.28, 0);
    for (const part of ["header", ".step-controls", ".close"]) await expect(preview.locator(part)).toBeInViewport({ ratio: 1 });
    expect(await preview.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    await expectHeaderLine();
  });
  await octave.quit();
});
