import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyBrief, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { conflictFlow, walkthrough } from "../support/flow-pages.ts";
import { addRepositories, openHandoff } from "../support/handoff.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { studioFolder, writeMap, type MapPage } from "../support/map-pages.ts";
import { paneSettled } from "../support/right-pane.ts";
import { clickInPage } from "../support/studio.ts";

type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const inStudio = (octave: Instance, name: string | RegExp) => studio(octave).getByRole("button", { name, exact: true });
const map = (octave: Instance) => studio(octave).getByRole("region", { name: "Map of the feature" });
const node = (octave: Instance, name: string) => map(octave).getByRole("group", { name, exact: true });
const tag = (octave: Instance, name: string) => node(octave, name).getByRole("button", { name: "Context", exact: true });
const tip = (octave: Instance) => octave.page.getByRole("tooltip").filter({ hasText: "no approval is needed", visible: true });
const heading = (octave: Instance) => studio(octave).getByRole("heading", { level: 2 });
const names = ["Conflict notice", "Implementation", "Review", "Final merge"];
const around = names.slice(1);
const still = (octave: Instance) => octave.page.waitForTimeout(900);

async function reply(octave: Instance, work: () => void, words = "Show me the whole flow") {
  const { length } = (await workspace(octave)).runs;
  work();
  await octave.message.fill(words);
  await octave.message.press("ControlOrMeta+Enter");
  await expect.poll(async () => (await workspace(octave)).runs.length).toBe(length + 1);
  await octave.finishLatest(4);
  await expect.poll(async () => (await workspace(octave)).runs.filter(({ status }) => status === "streaming").length).toBeLessThanOrEqual(1);
}

async function openFlow(lab: Lab, profile: string, pages: readonly MapPage[], prepare: (folder: string) => void = () => {}) {
  const octave = await lab.open(profile);
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1680, 950));
  await octave.page.evaluate(() => (globalThis as unknown as Window).octave.designs.savePaneWidth(1060));
  await octave.page.reload();
  await octave.row("Octave", "Agent diagnostics").click();
  const folder = studioFolder(lab.root, profile);
  await reply(octave, () => {
    writeMap(folder, pages);
    prepare(folder);
  });
  await expect(octave.page.getByRole("region", { name: "Mockups in this reply" })).toBeVisible();
  await octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  await expect(map(octave)).toBeVisible();
  await paneSettled(octave.page);
  await inStudio(octave, "Fit all").click();
  return { octave, folder };
}

const pictureIsSeen = (octave: Instance, name: string) => expect.poll(() => node(octave, name).locator("img.picture").first().evaluate((image: any) => image.naturalWidth > 0)).toBe(true);
/** The pages as Octave has them, so that one can be told to be the same. */
const pagesOf = async (octave: Instance) => Object.fromEntries((await workspace(octave)).designs.revisions.map(({ id, studio: files }) => [files!.path, `${id} ${files!.digest}`]));

async function openPreview(octave: Instance, count: string) {
  await inStudio(octave, "More actions").click();
  await inStudio(octave, `Handoff preview${count}`).click();
  return octave.page.getByRole("dialog", { name: "Handoff preview" });
}

test("a flow shows its one change among the steps around it, and only that is reviewed, approved and handed over", async ({ lab }) => {
  const { octave } = await openFlow(lab, "flow", conflictFlow);
  const review = inStudio(octave, "Show me what changed · 1 screen");

  await test.step("all four are on one map, and each says what it is", async () => {
    for (const name of names) await pictureIsSeen(octave, name);
    await expect(node(octave, "Conflict notice").getByText("Design", { exact: true })).toBeVisible();
    await expect(node(octave, "Conflict notice").getByText("New", { exact: true })).toBeVisible();
    for (const name of around) {
      await expect(tag(octave, name)).toBeVisible();
      await expect(node(octave, name).getByText(/^(New|Changed)$/)).toHaveCount(0);
    }
    await expect(map(octave).locator(".link")).toHaveText(["Ask agent to resolve", "Review changes", "Merge into feature/search"]);
    await expect(map(octave).locator(".map-legend")).toContainText("Resolve conflicts · 1 design · 3 context");
    await expect(review).toBeVisible();
    await still(octave);
    await octave.screenshot("whole-flow-map");
  });

  await test.step("the marker explains itself to the pointer and to the keyboard", async () => {
    await expect(tip(octave)).toHaveCount(0);
    await tag(octave, "Implementation").hover();
    await expect(tip(octave)).toHaveText("This screen shows how the flow works. Nothing changes here, so no approval is needed.");
    await octave.screenshot("whole-flow-context-tip");
    await octave.page.mouse.move(5, 5);
    await expect(tip(octave)).toHaveCount(0);
    await node(octave, "Implementation").getByRole("button", { name: "Implementation", exact: true }).focus();
    await octave.page.keyboard.press("Tab");
    await expect(tag(octave, "Implementation")).toBeFocused();
    await expect(tip(octave)).toBeVisible();
    // Only the explanation goes, and the Studio stays.
    await octave.page.keyboard.press("Escape");
    await expect(tip(octave)).toHaveCount(0);
    await expect(map(octave)).toBeVisible();
  });

  await test.step("the actions of the pages lead through the flow, and the count stays", async () => {
    await node(octave, "Conflict notice").getByRole("button", { name: "Conflict notice", exact: true }).click();
    await expect(heading(octave)).toHaveText("Conflict notice");
    await expect(inStudio(octave, "Approve")).toBeVisible();
    await still(octave);
    await octave.screenshot("whole-flow-design");
    const clicks: [string, string, string][] = [["Conflict notice · B1", "button", "Implementation"], ["Implementation · D1", "button", "Review"], ["Review · C1", "button", "Final merge"]];
    for (const [page, selector, next] of clicks) {
      await clickInPage(octave, page, selector);
      await expect(heading(octave)).toHaveText(next);
      await expect(studio(octave).getByRole("group", { name: "This screen" })).toHaveCount(0);
      await expect(map(octave).locator(".map-legend")).toContainText("Context · Excluded from review");
      await expect(review).toBeVisible();
      await still(octave);
      if (next === "Implementation") await octave.screenshot("whole-flow-context");
    }
    // What was done in a page stays in it.
    await clickInPage(octave, "Final merge · A1", "button");
    await expect(octave.page.frameLocator('iframe[title="Final merge · A1"]').locator("#state")).toHaveText("✓ Merged into main");
  });

  await test.step("the arrow keys and the buttons go the same way", async () => {
    await expect(inStudio(octave, "Next screen")).toBeDisabled();
    await inStudio(octave, "Previous screen").click();
    await expect(heading(octave)).toHaveText("Review");
    // The button still has the focus.
    await octave.page.keyboard.press("ArrowLeft");
    await expect(heading(octave)).toHaveText("Implementation");
    await octave.page.keyboard.press("ArrowRight");
    await expect(heading(octave)).toHaveText("Review");
    await inStudio(octave, "Fit all").click();
    await expect(heading(octave)).toHaveText("Studio");
    await octave.page.keyboard.press("ArrowRight");
    await expect(heading(octave)).toHaveText("Conflict notice");
    await inStudio(octave, "Fit all").click();
    await map(octave).getByRole("button", { name: "Review changes", exact: true }).click();
    await expect(heading(octave)).toHaveText("Review");
    await expect(review).toBeVisible();
  });

  await test.step("the focused mode of a context screen offers no approval either", async () => {
    await node(octave, "Review").getByRole("button", { name: "Open Review in focused mode" }).click();
    await expect(octave.page.locator('iframe[title="Preview of C1"]')).toBeVisible();
    await expect(inStudio(octave, /^(Approve|Set aside) C1$/)).toHaveCount(0);
    await expect(studio(octave).locator(":scope > header").getByRole("button", { name: "Context", exact: true })).toBeVisible();
    await octave.screenshot("whole-flow-focused-mode");
    await inStudio(octave, "← Map").click();
  });

  await test.step("the review has one stop", async () => {
    await inStudio(octave, "Fit all").click();
    await review.click();
    const panel = studio(octave).getByRole("region", { name: "Review", exact: true });
    await expect(panel.getByRole("navigation", { name: "Screens in this review" }).getByRole("button")).toHaveText(["Conflict notice"]);
    await panel.getByRole("button", { name: "Finish review" }).click();
    await expect(inStudio(octave, "Nothing new")).toBeVisible();
  });

  await test.step("Handoff counts and takes the design alone", async () => {
    let preview = await openPreview(octave, " · 0 of 1");
    await expect(preview).toContainText("0 of 1 screen included.");
    await octave.page.keyboard.press("Escape");
    await node(octave, "Conflict notice").getByRole("button", { name: "Conflict notice", exact: true }).click();
    await inStudio(octave, "Approve").click();
    await expect(inStudio(octave, "Approved")).toBeVisible();
    preview = await openPreview(octave, " · 1 of 1");
    await expect(preview).toContainText("1 of 1 screen included.");
    await expect(preview).toContainText("3 context screens stay on the map.");
    await expect(preview.getByRole("listitem")).toHaveCount(1);
    await expect(preview).not.toContainText("No approved mockup");
    await octave.screenshot("whole-flow-handoff-preview");
    await octave.page.keyboard.press("Escape");

    await addRepositories(octave, fixtureIds.octave, [join(lab.root, "shop")]);
    await octave.page.evaluate(([id, brief]) => (globalThis as unknown as Window).octave.saveBrief(id, { ...brief, goal: "Let an agent resolve the conflicts.", acceptanceChecks: "As in A1, B1 and C1." }), [fixtureIds.diagnostics, emptyBrief] as const);
    await octave.page.reload();
    await octave.row("Octave", "Agent diagnostics").click();
    await openHandoff(octave.page);
    const handoff = octave.page.getByRole("dialog").filter({ has: octave.page.getByRole("article", { name: "Brief" }) });
    await expect(handoff.getByRole("region", { name: "Mockup inclusion" }).getByRole("listitem")).toHaveText([/^B1 Conflict notice/]);
    await expect(handoff).not.toContainText("won’t be sent");
    await octave.screenshot("whole-flow-handoff");
    await handoff.getByRole("button", { name: /^Approve & start/ }).click();
    await expect(handoff).toHaveCount(0);
    const { briefWork } = await workspace(octave);
    const artifacts = JSON.stringify(briefWork).match(/"kind":"(design|studio-flow)","label":"[^"]*"/g);
    expect(new Set(artifacts)).toEqual(new Set([expect.stringContaining("B1")]));
  });
});

test("a walkthrough without a change has nothing to review and nothing for Handoff", async ({ lab }) => {
  const { octave } = await openFlow(lab, "walk", walkthrough);
  await expect(map(octave).locator(".map-legend")).toContainText("0 designs · 4 context");
  await expect(inStudio(octave, "Nothing new")).toBeDisabled();
  for (const name of names) {
    await octave.page.keyboard.press("ArrowRight");
    await expect(heading(octave)).toHaveText(name);
    await expect(studio(octave).getByRole("group", { name: "This screen" })).toHaveCount(0);
    await expect(studio(octave).getByRole("region", { name: "Review", exact: true })).toHaveCount(0);
  }
  const preview = await openPreview(octave, "");
  await expect(preview).toContainText("Nothing goes to Handoff.");
  await expect(preview.getByRole("listitem")).toHaveCount(0);
  await octave.screenshot("whole-flow-nothing-proposed");
});

test("a step without its preview keeps its place, and a retry brings back only that one", async ({ lab }) => {
  const lost = (folder: string) => join(folder, "review/v1/index.html");
  const { octave, folder } = await openFlow(lab, "missing", conflictFlow, (path) => rmSync(lost(path)));
  await node(octave, "Conflict notice").getByRole("button", { name: "Conflict notice", exact: true }).click();
  await inStudio(octave, "Approve").click();
  await expect(inStudio(octave, "Approved")).toBeVisible();
  await inStudio(octave, "Fit all").click();
  const before = await pagesOf(octave);
  const { approvals } = (await workspace(octave)).designs;

  await test.step("its role, words and arrows are there", async () => {
    await expect(map(octave).getByRole("article", { name: "Review, preview missing" })).toBeVisible();
    await expect(tag(octave, "Review")).toBeVisible();
    await expect(node(octave, "Review")).toContainText("Check the result.");
    await expect(map(octave).locator(".link")).toHaveText(["Ask agent to resolve", "Review changes", "Merge into feature/search"]);
    const preview = await openPreview(octave, " · 1 of 1");
    await expect(preview).not.toContainText("Review");
    await octave.page.keyboard.press("Escape");
    for (const name of ["Implementation", "Final merge"]) await pictureIsSeen(octave, name);
    await still(octave);
    await octave.screenshot("whole-flow-missing-preview");
  });

  await test.step("the retry asks for that page alone", async () => {
    await node(octave, "Review").getByRole("button", { name: "Review", exact: true }).click();
    await still(octave);
    await node(octave, "Review").getByRole("button", { name: "Retry this step" }).click();
    await expect(node(octave, "Review").getByRole("button", { name: "Will be retried" })).toHaveAttribute("aria-pressed", "true");
    await reply(octave, () => writeFileSync(lost(folder), conflictFlow[2]!.html), "Go on");
    const sent = (await workspace(octave)).entries.findLast(({ role }) => role === "user")!.text;
    expect(sent).toContain("Write only its page again, in studio/review/v1.");
    await expect(map(octave).locator(".node")).toHaveCount(4);
    await expect(map(octave).locator("[data-planned]:is(article)")).toHaveCount(0);
    await pictureIsSeen(octave, "Review");
    await expect(tag(octave, "Review")).toBeVisible();
    const { "review/v1": back, ...others } = await pagesOf(octave);
    expect(back).toBeDefined();
    expect(others).toEqual(before);
    expect((await workspace(octave)).designs.approvals).toEqual(approvals);
    await inStudio(octave, "Fit all").click();
    await still(octave);
    await octave.screenshot("whole-flow-preview-restored");
  });
});

test("a picture that failed is taken again alone", async ({ lab }) => {
  const { octave } = await openFlow(lab, "picture", conflictFlow.map((each) => (each.path === "session/v1" ? { ...each, html: "<!doctype html><title>Stuck</title><h1>Stuck</h1><script>for (;;) {}</script>" } : each)));
  const again = node(octave, "Implementation").getByRole("button", { name: /^Try the picture of Implementation · D1 again$/ });
  await expect(node(octave, "Implementation")).toContainText("No picture", { timeout: 30_000 });
  await expect(tag(octave, "Implementation")).toBeVisible();
  const address = await node(octave, "Review").locator("img.picture").getAttribute("src");
  await inStudio(octave, "Zoom in").click();
  await inStudio(octave, "Zoom in").click();
  await still(octave);
  await octave.screenshot("whole-flow-no-picture");
  await again.click();
  // The page is still stuck, so the second try ends the same way, and nothing else was touched.
  await expect(again).toHaveCount(0);
  await expect(again).toBeAttached({ timeout: 30_000 });
  expect(await node(octave, "Review").locator("img.picture").getAttribute("src")).toBe(address);
});
