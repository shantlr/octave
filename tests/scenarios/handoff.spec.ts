import { once } from "node:events";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { designReference, emptyBrief, type OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import type { Page } from "@playwright/test";
import { colorsOf } from "../support/button-colors.ts";
import { expect, test, type Instance } from "../support/lab.ts";
import { approvedState, startPaste } from "../support/studio.ts";

type Window = { octave: OctaveBridge };
const { diagnostics, checkout } = fixtureIds;

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const button = (octave: Instance, name: string | RegExp) => octave.page.getByRole("button", { name, exact: true });
const field = (octave: Instance, name: string) => octave.page.getByRole("textbox", { name, exact: true });
const studio = (octave: Instance) => octave.page.getByRole("complementary", { name: "Design Studio" });
const design = (octave: Instance) => octave.page.getByRole("group", { name: "Design", exact: true });
const text = (octave: Instance) => octave.page.getByLabel("Brief preview");
const approved = (octave: Instance) => octave.page.getByRole("group", { name: "Approved brief" });
const status = (octave: Instance, words: string) => octave.page.getByRole("status").filter({ hasText: words });
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height] as const);

/** A look that a picture can tell apart, and things that must neither run nor load. */
const page = (title: string, color: string, address = "http://127.0.0.1:9") => `<!doctype html><!-- One --><html lang="en"><!-- Two --><head><title>${title}</title><style>body{margin:0;padding:48px;background:${color};font:28px system-ui}</style><script>document.title = "It ran"; fetch("${address}/script")</script></head><body onload="document.title = 'It ran'"><h1>${title}</h1><p>Last event: tool call</p><img src="${address}/picture.png" alt=""></body></html>`;

async function openDiagnostics(octave: Instance) {
  await octave.row("Octave", "Agent diagnostics").click();
}

async function openHandoff(octave: Instance) {
  await button(octave, "Discussion menu").click();
  await button(octave, "Decisions & brief history").click();
  await expect(octave.page.getByRole("dialog", { name: "Handoff" })).toBeVisible();
}

async function approveAndReview(octave: Instance) {
  await button(octave, "Approve & implement").click();
  await octave.page.getByRole("dialog", { name: "Implement now" }).waitFor();
  await octave.page.keyboard.press("Escape");
  await expect(octave.page.getByRole("dialog")).toHaveCount(0);
  await button(octave, "Discussion menu").click();
  await button(octave, "Decisions & brief history").click();
  await button(octave, "Ready").click();
}

async function leaveHandoff(octave: Instance) {
  await octave.page.keyboard.press("Escape");
  await expect(octave.page.getByRole("dialog")).toHaveCount(0);
}

/** Through the Studio, as a person does it. */
async function approveNew(octave: Instance, label: string, html: string) {
  if ((await studio(octave).count()) === 0) await octave.page.locator(".conversation > header").getByRole("button", { name: "Studio", exact: true }).click();
  const start = studio(octave).getByRole("button", { name: "Paste HTML", exact: true });
  if ((await start.count()) > 0) await start.click();
  else await startPaste(octave);
  await studio(octave).getByRole("textbox", { name: "HTML" }).fill(html);
  const separate = studio(octave).getByRole("radio", { name: "New direction on its own" });
  if ((await separate.count()) > 0) await separate.check();
  await studio(octave).getByRole("button", { name: "Open preview" }).click();
  await studio(octave).getByRole("button", { name: `Approve ${label}`, exact: true }).click();
  await expect(approvedState(octave)).toHaveText(/ is approved$/);
}

/** Without the Studio, for tests that are about something else. */
const addDesign = (octave: Instance, id: string, discussionId: string, isApproved = true) =>
  octave.page.evaluate(
    async ([revisionId, discussion, html, approve]) => {
      const { designs } = (globalThis as unknown as Window).octave;
      await designs.add({ revisionId, discussionId: discussion, title: revisionId, html, source: { kind: "paste" }, place: { type: "separate" } });
      if (approve) await designs.approve(`approval-${revisionId}`, revisionId);
    },
    [id, discussionId, page(id, "#fff6ec"), isApproved] as const,
  );

/** `null` closes the dialog without a choice. */
async function answerFolderDialog(octave: Instance, folder: string | null) {
  await octave.app.evaluate(({ dialog }, path) => {
    const global = globalThis as unknown as { asked: number };
    global.asked = 0;
    dialog.showOpenDialog = () => {
      global.asked += 1;
      return Promise.resolve({ canceled: path === null, filePaths: path === null ? [] : [path] });
    };
  }, folder);
  return () => octave.app.evaluate(() => (globalThis as unknown as { asked: number }).asked);
}

async function exportFolder(octave: Instance, folder: string | null) {
  const asked = await answerFolderDialog(octave, folder);
  await button(octave, "Export folder…").click();
  await expect(button(octave, "Export folder…")).toBeEnabled();
  return asked;
}

async function screenshot(octave: Instance, name: string, target: Page = octave.page) {
  const folder = process.env["OCTAVE_SCREENSHOTS"];
  // A frame draws a moment after its place is there.
  await octave.page.waitForTimeout(200);
  if (folder) await target.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

/** A window of its own, without the bridge and without a network, as a browser of someone else would be. */
async function openOffline(octave: Instance, file: string) {
  const opened = octave.app.waitForEvent("window");
  await octave.app.evaluate(async ({ BrowserWindow, session }, address) => {
    const apart = session.fromPartition("reader");
    const global = globalThis as unknown as { outside: string[] };
    global.outside = [];
    apart.webRequest.onBeforeRequest(({ url }, answer) => {
      const isOutside = !/^(file|devtools|data):/.test(url);
      if (isOutside) global.outside.push(url);
      answer({ cancel: isOutside });
    });
    const reader = new BrowserWindow({ show: false, width: 900, height: 600, webPreferences: { session: apart, sandbox: true } });
    await reader.loadURL(address);
  }, pathToFileURL(file).href);
  return { reader: await opened, outside: () => octave.app.evaluate(() => (globalThis as unknown as { outside: string[] }).outside) };
}

test("an approved brief keeps A1 after B1 is approved and after a restart, and its folder opens anywhere", async ({ lab }) => {
  let visits = 0;
  const server = createServer((_request, response) => {
    visits += 1;
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const octave = await lab.open("handoff");
    await openDiagnostics(octave);
    await approveNew(octave, "A1", page("Quiet log", "#e8f4ee", address));
    let frozen = "";

    await test.step("the approved design joins automatically", async () => {
      await openHandoff(octave);
      await expect(design(octave)).toContainText("A1 · Quiet log");
      await expect(design(octave).frameLocator("iframe").first().locator("h1")).toHaveText("Quiet log");
      await octave.page.getByRole("button", { name: "Edit brief" }).click();
      await field(octave, "Goal").fill("Show the last events.");
      await design(octave).getByRole("button", { name: /Quiet log/ }).click();
      await expect(button(octave, "Close preview")).toBeVisible();
      await expect(design(octave).frameLocator("iframe").last().locator("h1")).toHaveText("Quiet log");
      await octave.page.keyboard.press("Escape");
      await expect(field(octave, "Goal")).toHaveValue("Show the last events.");
      const { designs } = await workspace(octave);
      const { id, directionId } = designs.revisions[0]!;
      await expect(text(octave)).toContainText(`## Artifacts\n\n- A1 (design ${directionId}, revision ${id})`);
      await design(octave).scrollIntoViewIfNeeded();
      await screenshot(octave, "80-design-offered");
      frozen = (await text(octave).textContent())!;
      await approveAndReview(octave);
      await expect(approved(octave)).toContainText("Design when it was approved");
      await screenshot(octave, "81-ready-with-design");
    });

    await test.step("a later approval updates the working brief only", async () => {
      await octave.page.getByRole("button", { name: "Edit brief" }).click();
      await field(octave, "Goal").fill("Show the last events, and who asked.");
      await leaveHandoff(octave);
      await approveNew(octave, "B1", page("Loud board", "#ffd9c7", address));
      await openHandoff(octave);
      await octave.page.getByRole("button", { name: "Edit brief" }).click();
      await expect(text(octave)).toContainText("- B1 (design");
      await expect(design(octave).last().frameLocator("iframe").first().locator("h1")).toHaveText("Loud board");
      await expect(field(octave, "Goal")).toHaveValue("Show the last events, and who asked.");
      await expect(design(octave)).toHaveCount(2);
    });
    await octave.quit();

    const again = await lab.open("handoff");
    await openDiagnostics(again);
    await openHandoff(again);
    await expect(text(again)).toContainText("- B1 (design");
    await button(again, "Ready").click();
    await test.step("the buttons of the preview have one color, whether their words change while they wait or not", async () => {
      const ink = "rgb(32, 33, 57)";
      expect((await colorsOf(button(again, "Save as…"))).words).toEqual({ "Save as…": ink });
      expect((await colorsOf(button(again, "Export folder…"))).words).toEqual({ "Export folder…": ink });
      expect((await colorsOf(button(again, "Copy Markdown"))).words).toEqual({ "Copy Markdown": ink });
      await again.page.screenshot({ path: "test-reports/screenshots/handoff-ready-buttons.png", animations: "disabled", scale: "css" });
    });
    expect(await again.page.getByLabel("Approved Markdown").textContent()).toBe(frozen);
    await expect(approved(again)).toContainText("A1 · Quiet log");
    await expect(approved(again).frameLocator("iframe").locator("h1")).toHaveText("Quiet log");

    const target = join(lab.root, "exports");
    mkdirSync(target);
    await exportFolder(again, target);
    await expect(status(again, "Saved in the folder octave-handoff")).toBeVisible();
    await screenshot(again, "83-exported");
    await exportFolder(again, target);
    await expect(status(again, "Saved in the folder octave-handoff-2")).toBeVisible();

    await test.step("the folder is moved, and opens without Octave's data or a network", async () => {
      const moved = join(lab.root, "somewhere else");
      renameSync(join(target, "octave-handoff"), moved);
      expect(readdirSync(moved).toSorted()).toEqual(["brief.md", "design.html", "index.html"]);
      expect(readFileSync(join(moved, "brief.md"), "utf8")).toBe(frozen);
      const { reader, outside } = await openOffline(again, join(moved, "index.html"));
      const { briefWork, designs } = await workspace(again);
      for (const known of [briefWork.revisions[0]!.id, designs.revisions[0]!.id, "Ready 1", "A1, Quiet log"]) await expect(reader.locator("body")).toContainText(known);
      await screenshot(again, "84-overview", reader);
      await reader.getByRole("link", { name: "Design" }).click();
      await expect(reader.getByRole("heading")).toHaveText("Quiet log");
      await expect(reader).toHaveTitle("Quiet log");
      expect(await reader.evaluate(() => (globalThis as any).getComputedStyle((globalThis as any).document.body).backgroundColor)).toBe("rgb(232, 244, 238)");
      await screenshot(again, "85-design-of-the-folder", reader);
      await reader.goBack();
      await reader.getByRole("link", { name: "Brief" }).click();
      await expect(reader.locator("body")).toContainText("Show the last events.");
      await expect(reader.locator("body")).not.toContainText("who asked");
      expect(await outside()).toEqual([]);
      await reader.close();
    });
    expect(visits).toBe(0);
    await again.quit();
  } finally {
    await server[Symbol.asyncDispose]();
  }
});

test("a brief without a design exports as text, and cancelled or failed exports are no success", async ({ lab }) => {
  const octave = await lab.open("text-only");
  await openDiagnostics(octave);
  await openHandoff(octave);
  await expect(design(octave)).toHaveCount(0);
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  await field(octave, "Goal").fill("Only words.");
  await approveAndReview(octave);
  await expect(approved(octave)).toContainText("Only words.");
  await expect(approved(octave)).not.toContainText("Design when");

  const target = join(lab.root, "exports");
  mkdirSync(join(target, "octave-handoff"), { recursive: true });
  writeFileSync(join(target, "octave-handoff", "brief.md"), "Older");

  const asked = await exportFolder(octave, null);
  expect(await asked()).toBe(1);
  await expect(status(octave, "Saved")).toHaveCount(0);
  expect(readdirSync(target)).toEqual(["octave-handoff"]);

  await exportFolder(octave, target);
  await expect(status(octave, "Saved in the folder octave-handoff-2")).toBeVisible();
  expect(readdirSync(join(target, "octave-handoff-2")).toSorted()).toEqual(["brief.md", "index.html"]);
  expect(readFileSync(join(target, "octave-handoff", "brief.md"), "utf8")).toBe("Older");

  const locked = join(lab.root, "locked");
  mkdirSync(locked, { mode: 0o555 });
  await exportFolder(octave, locked);
  await expect(status(octave, "Could not write the folder. Nothing was exported.")).toBeVisible();
  expect(readdirSync(locked)).toEqual([]);
  chmodSync(locked, 0o755);

  await test.step("a small window has room for the buttons", async () => {
    await resize(octave, 760, 480);
    await expect.poll(() => octave.page.getByRole("dialog").evaluate((element: any) => element.getBoundingClientRect().right <= 760 && [...element.querySelectorAll("footer button")].every((child: any) => child.getBoundingClientRect().left >= child.closest(".brief-preview").getBoundingClientRect().left && child.getBoundingClientRect().right <= element.getBoundingClientRect().right && child.getBoundingClientRect().top >= element.querySelector(".brief-ready-state").getBoundingClientRect().bottom && child.scrollWidth <= child.clientWidth) && [...element.querySelectorAll(".brief-preview, .brief-side")].every((part: any) => part.scrollWidth <= part.clientWidth))).toBe(true);
    await screenshot(octave, "86-small-window");
  });
  await octave.quit();
});

test("a design of another discussion, a lost one and raw markup stay out", async ({ lab }) => {
  const octave = await lab.open("forged");
  await openDiagnostics(octave);
  await addDesign(octave, "own", diagnostics);
  await addDesign(octave, "foreign", checkout);
  await openHandoff(octave);
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  await field(octave, "Goal").fill("Goal");
  await approveAndReview(octave);
  await expect(approved(octave)).toContainText("A1 · own");
  const { designs, briefWork } = await workspace(octave);
  const ready = briefWork.revisions[0]!.id;

  await test.step("the trusted side refuses a forged reference, whoever asks", async () => {
    const forged = { ...emptyBrief, goal: "Goal", artifacts: [designReference(designs.revisions.find(({ id }) => id === "foreign")!, "A1")] };
    const answers = await octave.page.evaluate(
      async ([discussionId, brief]) => {
        const bridge = (globalThis as unknown as Window).octave;
        return [await bridge.saveBrief(discussionId, brief), await bridge.briefs.approve(discussionId, "forged", brief, "# Any\n")];
      },
      [diagnostics, forged] as const,
    );
    expect(answers).toEqual([{ status: "rejected", reason: "unknown-design" }, { status: "rejected", reason: "unknown-design" }]);
    expect((await workspace(octave)).briefs[diagnostics]!.artifacts).toMatchObject([{ revision: "own" }]);

    const asked = await answerFolderDialog(octave, lab.root);
    const send = (revisionId: string, html: string) =>
      octave.page.evaluate(([brief, id, markup]) => (globalThis as unknown as Window).octave.briefs.exportFolder(brief, { revisionId: id, html: markup }).then((result) => result, () => "refused"), [ready, revisionId, html] as const);
    expect(await send("foreign", page("foreign", "#fff"))).toEqual({ status: "rejected", reason: "missing-design" });
    expect(await send("own", page("own", "#fff"))).toBe("refused");
    expect(await octave.page.evaluate((brief) => (globalThis as unknown as Window).octave.briefs.exportFolder(brief, null), ready)).toEqual({ status: "rejected", reason: "missing-design" });
    expect(await asked()).toBe(0);
  });
  await octave.quit();

  // Octave never removes a design, so only a damaged profile can lose one.
  const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"));
  database.exec(`PRAGMA foreign_keys = OFF; DELETE FROM design_approvals WHERE revision_id = 'own'; DELETE FROM design_revisions WHERE id = 'own'`);
  database.close();
  const again = await lab.open("forged");
  await openDiagnostics(again);
  await openHandoff(again);
  await button(again, "Ready").click();
  await expect(approved(again)).toContainText("A1 could not be read.");
  const asked = await exportFolder(again, lab.root);
  await expect(status(again, "The design of this brief could not be read, so nothing was exported.")).toBeVisible();
  expect(await asked()).toBe(0);
  expect(readdirSync(lab.root)).not.toContain("octave-handoff");
  await screenshot(again, "87-lost-design");
  await again.page.getByRole("button", { name: "Edit brief" }).click();
  await field(again, "Goal").fill("Still mine");
  await expect.poll(async () => (await workspace(again)).briefs[diagnostics]!.goal).toBe("Still mine");
  await button(again, "Preview").click();
  await expect(text(again)).not.toContainText("Artifacts");
  await again.quit();
});

test("an agent that drafts gets no page, and another approval meanwhile changes neither its work nor yours", async ({ lab }) => {
  const octave = await lab.open("drafting");
  await openDiagnostics(octave);
  await octave.message.fill("The screen shows why an agent stopped.\n\n```html\n<!doctype html><title>Secret page</title>\n```");
  await octave.message.press("ControlOrMeta+Enter");
  await expect(octave.page.locator(".bubble")).toHaveCount(1);
  await octave.finishLatest(4);
  await expect(octave.reply.last()).toContainText("nothing left this computer");
  await addDesign(octave, "first", diagnostics);
  await openHandoff(octave);
  await button(octave, "Draft with agent").click();
  await expect(button(octave, "Stop drafting")).toBeVisible();
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  await field(octave, "Parked for later").fill("My own words");
  await addDesign(octave, "second", diagnostics);
  await expect(design(octave)).toContainText(["A1 · first", "B1 · second"]);

  const { lastDraftPrompt } = await octave.controlAgent({ type: "stats" });
  expect(lastDraftPrompt).toContain("The screen shows why an agent stopped.");
  expect(lastDraftPrompt).toContain("[HTML left out]");
  expect(lastDraftPrompt).not.toMatch(/Secret page|doctype|<h1>/);

  const { id } = (await workspace(octave)).briefWork.drafts.at(-1)!;
  for (let step = 0; step < 2; step += 1) await octave.controlAgent({ type: "deliver", runId: id });
  await button(octave, "Review suggestions").click();
  await button(octave, "Add all").click();
  await expect(field(octave, "Goal")).toHaveValue("The screen shows why an agent stopped.");
  await expect.poll(async () => (await workspace(octave)).briefs[diagnostics]).toMatchObject({ goal: "The screen shows why an agent stopped.", parked: "My own words", artifacts: [{ label: "A1", revision: "first" }, { label: "B1", revision: "second" }, { kind: "studio-flow" }] });
  await octave.quit();
});
