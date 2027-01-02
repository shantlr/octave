import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { prepareProfile } from "../../apps/desktop/src/main/profile.ts";
import { Store } from "../../packages/core/src/store.ts";
import { Ideas } from "../../packages/core/src/ideas/ideas.ts";
import { ideaTool } from "../../packages/core/src/ideas/tool.ts";
import { migrations } from "../../packages/core/src/migrations.ts";
import { expectClear } from "../support/fades.ts";
import { expect, test, type Instance } from "../support/lab.ts";
import { paneSettled } from "../support/right-pane.ts";
import { chooseModel, field } from "../support/select.ts";
import { expectNear } from "../support/near.ts";

const shortReply = 4;
const wholeReply = "Noted. This reply comes from a script, so nothing left this computer.";
type Window = { octave: OctaveBridge };

const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const button = (octave: Instance, name: string | RegExp) => octave.page.getByRole("button", { name, exact: true });
const notes = (octave: Instance) => octave.page.getByRole("region", { name: "Notes", exact: true });
const rows = (octave: Instance) => notes(octave).locator(".idea-row");
const note = (octave: Instance) => octave.page.getByRole("textbox", { name: "Note", exact: true });
const noteState = (octave: Instance) => octave.page.getByRole("region", { name: "Note", exact: true }).getByRole("status");
const suggestions = (octave: Instance) => notes(octave).getByRole("region", { name: "Suggestions" });
const suggestion = (octave: Instance, name: string) => suggestions(octave).getByRole("listitem", { name, exact: true });
const bubbles = (octave: Instance) => octave.page.locator(".bubble");
/** The words that are marked after a jump to a source. */
const marked = (octave: Instance) => octave.page.evaluate(() => [...((globalThis as unknown as { CSS: { highlights: Map<string, Set<unknown>> } }).CSS.highlights.get("source") ?? [])].map(String));
const resize = (octave: Instance, width: number, height: number) => octave.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(size[0]!, size[1]!), [width, height]);

const shot = (octave: Instance, name: string) => octave.page.screenshot({ path: `test-reports/screenshots/${name}.png`, animations: "disabled" });

const dialog = (octave: Instance) => octave.page.getByRole("dialog", { name: "Ideas", exact: true });
const search = (octave: Instance) => dialog(octave).getByRole("searchbox", { name: "Search ideas" });
/** The button that selects an idea. */
const entry = (octave: Instance, text: string) => rows(octave).filter({ hasText: text }).getByRole("button");

async function closeIdeas(octave: Instance) {
  await octave.page.keyboard.press("Escape");
  await expect(octave.page.locator("dialog")).toHaveCount(0);
}

/** It grows while it opens, and so does everything that is measured in it. */
const settled = (octave: Instance) => expect.poll(() => dialog(octave).evaluate((element: any) => element.getAnimations({ subtree: true }).length)).toBe(0);

async function openIdeas(octave: Instance) {
  await expect(octave.page.locator("dialog")).toHaveCount(0);
  const project = await octave.page.locator(".conversation > header .home").textContent();
  await button(octave, `${project} ideas`).click();
  await expect(notes(octave)).toBeVisible();
  await settled(octave);
}

async function write(octave: Instance, text: string) {
  await button(octave, "New idea").click();
  await expect(note(octave)).toBeFocused();
  await octave.page.keyboard.insertText(text);
  await expect(noteState(octave)).toHaveText("Saved");
}

// Runs are grouped by discussion. Another project can be streaming at the same time.
async function finishIdeaReply(octave: Instance) {
  const { ideas, runs } = await workspace(octave);
  const active = runs.filter(run => run.status === "streaming" && ideas.links.some(link => link.discussionId === run.discussionId));
  expect(active).toHaveLength(1);
  for (let step = 0; step < shortReply; step++) await octave.controlAgent({ type: "deliver", runId: active[0]!.id });
}

async function send(octave: Instance, text: string) {
  await octave.message.fill(text);
  await octave.message.press("ControlOrMeta+Enter");
  await expect(bubbles(octave).last()).toHaveText(text);
  await octave.finishLatest(shortReply);
  await expect(octave.reply.last()).toHaveText(wholeReply);
}

/** Lets saves of notes fail, or work again. Everything else reaches the core. */
const failNotes = (octave: Instance, isFailing: boolean, type = "idea.save") =>
  octave.app.evaluate(({ ipcMain }, [failing, failingType]) => {
    const shared = globalThis as unknown as { failingType?: string; isWrapped?: boolean };
    shared.failingType = failing ? (failingType as string) : "";
    if (shared.isWrapped) return;
    shared.isWrapped = true;
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => (input.type === shared.failingType ? Promise.reject(new Error("Failed")) : original(event, input)));
  }, [isFailing, type] as const);

async function openDiagnostics(octave: Instance) {
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(octave.message).toHaveValue("Keep the last few events before a disconnect, ");
}

async function closeDiscussion(octave: Instance) {
  await button(octave, "Discussion menu").click();
  await button(octave, "Close discussion").click();
}

test("a note saves itself, can be found, and survives a restart and a mistaken delete", async ({ lab }) => {
  const octave = await lab.open("capture", { scenario: "empty" });
  const { page } = octave;
  // A name is enough for a project. There is no repository.
  await button(octave, "Create your first project").click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Garden");
  await page.keyboard.press("Enter");
  await openIdeas(octave);

  await test.step("the first note needs no button, and Enter adds lines", async () => {
    await expect(note(octave)).toBeFocused();
    await page.keyboard.type("Water the café plants");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Every second day");
    await expect(noteState(octave)).toHaveText("Saved");
    await expect(note(octave)).toHaveValue("Water the café plants\n\nEvery second day");
    await expect(rows(octave)).toHaveCount(1);
    expect((await workspace(octave)).discussions).toHaveLength(1);
  });

  await test.step("an empty new note is not kept, and search ignores accents and order", async () => {
    await write(octave, "Seed catalogue");
    await button(octave, "New idea").click();
    await expect(rows(octave)).toHaveCount(3);
    await entry(octave, "Seed").click();
    await expect(rows(octave)).toHaveCount(2);
    await page.getByRole("searchbox", { name: "Search ideas" }).fill("DAY cafe");
    await expect(rows(octave)).toHaveText([/Water the café plants/]);
    await page.getByRole("searchbox", { name: "Search ideas" }).fill("nowhere");
    await expect(page.getByText("No note has these words.")).toBeVisible();
    await page.getByRole("searchbox", { name: "Search ideas" }).fill("");
  });

  await test.step("a delete can be taken back", async () => {
    await rows(octave).filter({ hasText: "Seed" }).getByRole("button").click();
    await button(octave, "Delete").click();
    await expect(rows(octave)).toHaveCount(1);
    await button(octave, "Undo").click();
    await expect(note(octave)).toHaveValue("Seed catalogue");
  });
  await octave.quit();

  const again = await lab.open("capture", { scenario: "empty" });
  await openIdeas(again);
  await expect(rows(again)).toHaveText([/Seed catalogue/, /Water the café plants/]);
  await rows(again).last().getByRole("button").click();
  await expect(note(again)).toHaveValue("Water the café plants\n\nEvery second day");
  await again.quit();
});

test("a passage and a tangent become notes, the draft stays, and both lead back", async ({ lab }) => {
  const octave = await lab.open("sources");
  const { page } = octave;
  await openDiagnostics(octave);
  await send(octave, "What do we keep?");
  await octave.message.fill("Half a\nthought");

  await test.step("a selected passage is saved with its own words", async () => {
    await octave.reply.last().click({ clickCount: 3 });
    await expect(page.getByRole("dialog", { name: "Passage comment" })).toBeVisible();
    await octave.screenshot("50-passage");
    await page.getByRole("dialog", { name: "Passage comment" }).getByRole("button", { name: "Save idea" }).click();
    await expect(page.getByText("Saved to Ideas.")).toBeVisible();
    await expect(octave.message).toBeFocused();
    await expect(octave.message).toHaveValue("Half a\nthought");
    expect(await workspace(octave)).toMatchObject({ comments: [], ideas: { notes: [{ text: wholeReply, sources: [{ quote: wholeReply, start: 0 }] }] } });
  });

  await test.step("a tangent is saved beside the draft", async () => {
    await button(octave, "Save idea").click();
    await expect(page.getByRole("textbox", { name: "New idea" })).toBeFocused();
    await page.keyboard.type("Compare two runs");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Side by side");
    await octave.screenshot("51-tangent");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByRole("textbox", { name: "New idea" })).toHaveCount(0);
    await expect(octave.message).toHaveValue("Half a\nthought");
    await expect(bubbles(octave)).toHaveCount(1);
  });

  await test.step("the source survives an edit, and a closed discussion says that it reopens", async () => {
    await closeDiscussion(octave);
    await octave.row("OES", "Passenger types").click();
    await octave.page.getByRole("region", { name: "OES" }).getByRole("button", { name: "OES menu" }).click();
    await page.getByRole("button", { name: "Ideas", exact: true }).click();
    // OES has none of the notes of Octave.
    await expect(rows(octave)).toHaveText([/New idea/]);
    await closeIdeas(octave);
    await button(octave, /^Settings/).click();
    await page.getByRole("button", { name: "Projects", exact: true }).click();
    await page.getByRole("button", { name: /^Octave \d/ }).click();
    await button(octave, "Octave ideas").click();
    await rows(octave).filter({ hasText: "Noted." }).getByRole("button").click();
    await note(octave).fill("Say where a reply comes from");
    await expect(noteState(octave)).toHaveText("Saved");
    const origin = page.getByRole("region", { name: "Where it came from" });
    await expect(origin.locator("blockquote")).toHaveText(wholeReply);
    await octave.screenshot("52-source");
    await origin.getByRole("button", { name: "Agent diagnostics Reopen" }).click();
    await expect.poll(() => marked(octave)).toEqual([wholeReply]);
    await expect(octave.message).toHaveValue("Half a\nthought");
    await octave.screenshot("53-jump");
    await page.getByRole("heading", { name: "Agent diagnostics", level: 1 }).click();
    await expect.poll(() => marked(octave)).toEqual([]);
  });
  await octave.quit();

  const again = await lab.open("sources");
  await openDiagnosticsAgain(again);
  await openIdeas(again);
  await expect(rows(again)).toHaveText([/Compare two runs/, /Say where a reply comes from/]);
  // Only the passage leads back to the discussion.
  expect((await workspace(again)).ideas.notes.map(({ sources }) => sources.length)).toEqual([1, 0]);
  await again.quit();
});

async function openDiagnosticsAgain(octave: Instance) {
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(octave.message).toHaveValue("Half a\nthought");
}

test("a source far up in a long discussion is loaded and found", async ({ lab }) => {
  const octave = await lab.open("far", { scenario: "long-history" });
  await octave.page.evaluate(
    ([discussionId, projectId]) => (globalThis as unknown as Window).octave.ideas.save("idea-far", projectId!, "From long ago", { discussionId: discussionId!, entryId: `${discussionId}-turn-3-reply`, quote: "Sample answer 3.", start: 0 }),
    [fixtureIds.checkout, fixtureIds.oes],
  );
  await octave.row("OES", "Passenger types").click();
  await openIdeas(octave);
  await rows(octave).first().getByRole("button").click();
  await octave.page.getByRole("region", { name: "Where it came from" }).getByRole("button", { name: "Passenger types" }).click();
  await expect(octave.page.locator("dialog")).toHaveCount(0);
  await expect.poll(() => marked(octave)).toEqual(["Sample answer 3."]);
  await expect(octave.page.getByText("Sample answer 3.")).toBeInViewport();
  await expectClear(octave.page.getByTestId("thread"), octave.page.getByText("Sample answer 3."));
  await octave.quit();
});

test("the Ideabox shortcut follows the active project, and other keys still work in it", async ({ lab }) => {
  const octave = await lab.open("ideas-shortcut");
  const { page } = octave;
  const open = "ControlOrMeta+Shift+i";
  const owner = dialog(octave).locator(".home");
  await openDiagnostics(octave);
  const before = (await workspace(octave)).ideas.notes;
  await octave.message.focus();
  await page.keyboard.press(open);
  await expect(owner).toHaveText("Octave");
  expect((await workspace(octave)).ideas.notes).toEqual(before);
  await closeIdeas(octave);
  await expect(octave.message).toBeFocused();
  const newProject = button(octave, "New project");
  await newProject.click();
  await page.keyboard.press(open);
  await expect(newProject).toHaveAttribute("aria-current", "page");
  await expect(dialog(octave)).toHaveCount(0);
  await page.locator(".project-link", { hasText: "OES" }).click();
  await page.keyboard.press(open);
  await expect(owner).toHaveText("OES");
  await expect(rows(octave)).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+i");
  await expect(note(octave)).toBeFocused();
  await page.keyboard.insertText("Garden plans");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press(open);
  await expect(note(octave)).toBeFocused();
  await expect(note(octave)).toHaveValue("Garden plans");
  await expect(note(octave)).toHaveJSProperty("selectionStart", 11);
  await expect(note(octave)).toHaveJSProperty("selectionEnd", 12);
  await octave.screenshot("ideas-shortcut-draft");
  // A new discussion belongs to the project of the ideas, and Settings opens as from anywhere.
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.getByRole("dialog", { name: "New discussion" })).toContainText("OES");
  await closeIdeas(octave);
  await page.keyboard.press(open);
  await expect(note(octave)).toHaveValue("Garden plans");
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await expect(dialog(octave)).toHaveCount(0);
  await octave.quit();
});

test("an idea is always editable, and the send keys never leave it", async ({ lab }) => {
  const octave = await lab.open("always");
  const { page } = octave;
  await openDiagnostics(octave);
  await openIdeas(octave);
  const before = (await workspace(octave)).discussions.length;
  await write(octave, "Garden plans");
  await expect(button(octave, "Done")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Select Garden plans" }).check();
  await page.keyboard.press("ControlOrMeta+i");
  await expect(note(octave)).toBeFocused();
  await octave.screenshot("ideas-new");
  await page.keyboard.press("n");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Next season");
  // An idea is chosen for a discussion, and its button has the same keys.
  for (const place of [note(octave), button(octave, "Start discussion")]) {
    await place.focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(place).toBeFocused();
    await expect(note(octave)).toHaveValue("n\nNext season");
  }
  for (const text of ["Edited idea", "New thought"]) {
    if (text === "New thought") await page.keyboard.press("ControlOrMeta+i");
    await failNotes(octave, true);
    await note(octave).fill(text);
    await expect(dialog(octave).getByText("Not saved.", { exact: false })).toBeVisible();
    if (text === "Edited idea") await octave.screenshot("ideas-failure");
    // The words wait while another idea is open, and when Ideas closes.
    await entry(octave, "Garden plans").click();
    await expect(note(octave)).toHaveValue("Garden plans");
    await closeIdeas(octave);
    await openIdeas(octave);
    await rows(octave).first().getByRole("button").click();
    await expect(note(octave)).toHaveValue(text);
    await failNotes(octave, false);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(noteState(octave)).toHaveText("Saved");
    await expect(note(octave)).toBeFocused();
    expect((await workspace(octave)).ideas.notes.some(item => item.text === text)).toBe(true);
  }
  expect((await workspace(octave)).discussions).toHaveLength(before);
  await octave.quit();
});

test("Ideas opens over the work and leaves it as it was", async ({ lab }) => {
  const octave = await lab.open("over", { scenario: "long-history" });
  const { page } = octave;
  await resize(octave, 1280, 800);
  await octave.row("OES", "Passenger types").click();
  await octave.message.fill("Half a thought");
  const thread = page.getByTestId("thread");
  await thread.hover();
  await page.mouse.wheel(0, -900);
  await page.waitForTimeout(300);
  const before = await thread.evaluate((element: any) => element.scrollTop);
  const opacity = () => dialog(octave).evaluate((element: any) => Number((globalThis as any).getComputedStyle(element).opacity));

  await test.step("it fades in and out", async () => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const seen = await page.evaluate(async () => {
      const { document, getComputedStyle, requestAnimationFrame } = globalThis as any;
      const values: number[] = [];
      const watch = async (until: () => boolean) => {
        for (let frame = 0; frame < 120 && !until(); frame += 1) {
          await new Promise((done) => requestAnimationFrame(done));
          const element = document.querySelector("dialog.ideas");
          if (element) values.push(Number(getComputedStyle(element).opacity));
        }
      };
      const isBetween = () => values.some((value) => value > 0 && value < 1);
      document.querySelector('[aria-label="OES ideas"]').click();
      await watch(() => values.at(-1) === 1);
      const opens = isBetween();
      values.length = 0;
      document.querySelector("dialog.ideas > .close").click();
      await watch(() => !document.querySelector("dialog.ideas"));
      return { opens, closes: isBetween(), isGone: !document.querySelector("dialog.ideas") };
    });
    expect(seen).toEqual({ opens: true, closes: true, isGone: true });
  });

  await test.step("the message, its selection and the place in the discussion stay", async () => {
    await octave.message.focus();
    await octave.message.evaluate((field: any) => field.setSelectionRange(2, 5));
    await page.keyboard.press("ControlOrMeta+Shift+i");
    await expect(note(octave)).toBeFocused();
    await settled(octave);
    expect(await opacity()).toBe(1);
    const box = (await dialog(octave).boundingBox())!;
    expectNear(box.width, 900);
    expectNear(box.x + box.width / 2, 640, 2);
    await expect(octave.message).toHaveValue("Half a thought");
    await shot(octave, "ideas-over-work");
    await closeIdeas(octave);
    await expect(octave.message).toBeFocused();
    expect(await octave.message.evaluate((field: any) => [field.selectionStart, field.selectionEnd])).toEqual([2, 5]);
    await expect(octave.message).toHaveValue("Half a thought");
    expectNear(await thread.evaluate((element: any) => element.scrollTop), before);
  });

  await test.step("without motion it is there at once", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.keyboard.press("ControlOrMeta+Shift+i");
    await expect(dialog(octave)).toBeVisible();
    expect(await opacity()).toBe(1);
    await closeIdeas(octave);
    await expect(octave.message).toHaveValue("Half a thought");
  });
  await octave.quit();
});

test("ideas switch in place, and the editor can be resized", async ({ lab }) => {
  const octave = await lab.open("switch");
  const { page } = octave;
  await resize(octave, 1280, 800);
  await openDiagnostics(octave);
  await page.evaluate(async (projectId) => {
    for (let at = 1; at <= 14; at += 1) await (globalThis as unknown as Window).octave.ideas.save(`idea-${at}`, projectId, `Idea ${at}\n${at % 2 ? "With a second line" : ""}`, null);
  }, fixtureIds.octave);
  await openIdeas(octave);
  const list = notes(octave);
  const tops = () => rows(octave).evaluateAll((items: any[]) => items.map((item) => item.getBoundingClientRect().top));

  await test.step("the first idea is selected, and the search has the keyboard", async () => {
    await expect(note(octave)).toHaveValue("Idea 14\n");
    await expect(search(octave)).toBeFocused();
    await shot(octave, "ideas-side-by-side");
  });

  await test.step("rows stay, and the last of many clicks counts", async () => {
    const before = await tops();
    await page.evaluate(() => {
      const buttons = [...(globalThis as any).document.querySelectorAll(".idea-select")];
      for (const at of [3, 1, 4, 0, 2]) buttons[at].click();
    });
    await expect(note(octave)).toHaveValue("Idea 12\n");
    await expect(note(octave)).toBeFocused();
    await expect(list.locator("[aria-current]")).toHaveText(/Idea 12/);
    expect(await tops()).toEqual(before);
  });

  await test.step("the arrow keys go through the list", async () => {
    await entry(octave, "Idea 12").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(entry(octave, "Idea 10")).toBeFocused();
    await expect(note(octave)).toHaveValue("Idea 10\n");
    await page.keyboard.press("ArrowUp");
    await expect(note(octave)).toHaveValue("Idea 11\nWith a second line");
  });

  await test.step("a switch fades only when motion is welcome", async () => {
    const isMoving = async (name: string) => {
      await entry(octave, name).click();
      return page.locator(".idea-editor").evaluate((element: any) => element.getAnimations().length);
    };
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await isMoving("Idea 13")).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await page.evaluate(() => {
      const { document } = globalThis as any;
      document.querySelectorAll(".idea-select")[3].click();
      return new Promise((done) => (globalThis as any).requestAnimationFrame(() => done(document.querySelector(".idea-editor").getAnimations().length)));
    })).toBe(1);
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  const divider = page.getByRole("separator", { name: "Editor width" });
  const pane = page.locator(".idea-detail");
  const widthOf = async () => (await pane.boundingBox())!.width;
  await test.step("the divider moves with the pointer and the keys, and both sides stay usable", async () => {
    await expect(note(octave)).toHaveValue("Idea 11\nWith a second line");
    await note(octave).evaluate((field: any) => field.setSelectionRange(2, 4));
    const usual = await widthOf();
    expectNear(usual, 477, 2);
    const place = (await divider.boundingBox())!;
    await page.mouse.move(place.x, place.y + 200);
    await page.mouse.down();
    await page.mouse.move(place.x + 90, place.y + 200, { steps: 4 });
    await page.mouse.up();
    await expect.poll(widthOf).toBeLessThan(usual - 80);
    await expect(note(octave)).toHaveValue("Idea 11\nWith a second line");
    expect(await note(octave).evaluate((field: any) => [field.selectionStart, field.selectionEnd])).toEqual([2, 4]);
    await shot(octave, "ideas-resized");
    await divider.press("Home");
    await expect.poll(widthOf).toBe(270);
    await divider.press("End");
    await expect.poll(async () => (await list.boundingBox())!.width).toBeGreaterThanOrEqual(214);
    await divider.press("ArrowRight");
    const narrower = await widthOf();
    await divider.press("ArrowLeft");
    expectNear(await widthOf(), narrower + 16, 1);
    await divider.press("Enter");
    await expect.poll(widthOf).toBe(usual);
    await divider.press("Home");
    await divider.dblclick();
    await expect.poll(widthOf).toBe(usual);
  });

  await test.step("it comes back with the same idea, place and width", async () => {
    await divider.press("Home");
    await entry(octave, "Idea 2").click();
    await expect(entry(octave, "Idea 2")).toBeInViewport();
    const before = await list.evaluate((element: any) => element.scrollTop);
    expect(before).toBeGreaterThan(0);
    await closeIdeas(octave);
    await openIdeas(octave);
    await expect(note(octave)).toHaveValue("Idea 2\n");
    expectNear(await list.evaluate((element: any) => element.scrollTop), before);
    expect(await widthOf()).toBe(270);
  });
  await octave.quit();
});

test("a deleted idea comes back with its discussions, and stays when deleting fails", async ({ lab }) => {
  const octave = await lab.open("delete");
  const { page } = octave;
  await openDiagnostics(octave);
  await openIdeas(octave);
  for (const text of ["Lowest", "Phone approvals", "Highest"]) await write(octave, text);
  await entry(octave, "Phone").click();
  await expect(rows(octave).getByRole("img")).toHaveCount(0);
  await button(octave, "Start discussion").click();
  await finishIdeaReply(octave);
  await openIdeas(octave);
  const { discussions } = await workspace(octave);

  await test.step("the counts are only to be read", async () => {
    for (const place of [rows(octave).filter({ hasText: "Phone" }), page.getByRole("region", { name: "Note", exact: true })]) {
      await expect(place.getByRole("img", { name: "1 discussion" })).toBeVisible();
      await place.getByRole("img", { name: "1 discussion" }).click();
      await expect(dialog(octave)).toBeVisible();
      await expect(note(octave)).toHaveValue("Phone approvals");
    }
    await expect(dialog(octave).getByRole("img", { name: /merged/ })).toHaveCount(0);
  });

  await test.step("a failed delete changes nothing", async () => {
    await failNotes(octave, true, "idea.remove");
    await button(octave, "Delete").click();
    await expect(dialog(octave).getByRole("alert")).toHaveText("The idea was not deleted. Try again.");
    await expect(note(octave)).toHaveValue("Phone approvals");
    await failNotes(octave, false);
  });

  await test.step("the next idea takes its place, and each delete can be taken back", async () => {
    await button(octave, "Delete").click();
    await expect(note(octave)).toHaveValue("Lowest");
    await expect(button(octave, "Undo")).toBeFocused();
    await expect(dialog(octave).getByRole("alert")).toHaveCount(0);
    await shot(octave, "ideas-deleted");
    expect((await workspace(octave)).discussions).toEqual(discussions);
    await button(octave, "Delete").click();
    await expect(note(octave)).toHaveValue("Highest");
    await button(octave, "Undo").click();
    await expect(note(octave)).toHaveValue("Lowest");
    await button(octave, "Undo").click();
    await expect(note(octave)).toHaveValue("Phone approvals");
    await expect(button(octave, "Undo")).toHaveCount(0);
    await expect(rows(octave)).toHaveText([/Highest/, /Phone approvals/, /Lowest/]);
    await expect(rows(octave).getByRole("img", { name: "1 discussion" })).toHaveCount(1);
  });
  await octave.quit();
});

test("a new idea without words is never kept", async ({ lab }) => {
  const octave = await lab.open("empty-ideas");
  const { page } = octave;
  const inbox = (count: number) => expect(button(octave, `Inbox ${count}`)).toBeVisible();
  const texts = async () => (await workspace(octave)).ideas.notes.filter(({ isRemoved }) => !isRemoved).map(({ text }) => text);
  const add = "ControlOrMeta+i";
  await openDiagnostics(octave);

  await test.step("the editor of an empty Ideabox and blank ideas save nothing", async () => {
    await openIdeas(octave);
    await expect(note(octave)).toBeFocused();
    await closeIdeas(octave);
    await openIdeas(octave);
    for (const blank of ["", "   ", " \n\n "]) {
      await page.keyboard.press(add);
      await note(octave).fill(blank);
      await closeIdeas(octave);
      await openIdeas(octave);
      await expect(note(octave)).toHaveValue("");
    }
    await inbox(0);
    await closeIdeas(octave);
    await openIdeas(octave);
    await expect(rows(octave)).toHaveText([/New idea/]);
    expect((await workspace(octave)).ideas.notes).toEqual([]);
  });

  await write(octave, "Seed catalogue");
  const clearNew = async () => {
    await write(octave, "Garden plans");
    await inbox(2);
    await note(octave).fill(" ");
    await inbox(1);
    await expect(note(octave)).toBeFocused();
    await expect(noteState(octave)).toHaveText("Saves as you type");
  };

  await test.step("cleared ideas are discarded on every way out", async () => {
    await clearNew();
    await octave.screenshot("ideas-cleared");
    await page.keyboard.press(add);
    await expect(note(octave)).toHaveValue("");
    await expect(rows(octave)).toHaveCount(2);
    await octave.screenshot("ideas-discarded");
    await clearNew();
    await rows(octave).filter({ hasText: "Seed" }).getByRole("button").click();
    await expect(note(octave)).toHaveValue("Seed catalogue");
    await clearNew();
    await button(octave, "Delete").click();
    await expect(note(octave)).toHaveValue("Seed catalogue");
    await clearNew();
    await closeIdeas(octave);
    await openIdeas(octave);
    await inbox(1);
    expect(await texts()).toEqual(["Seed catalogue"]);
  });

  await test.step("replacement words stay in one idea", async () => {
    await clearNew();
    await page.keyboard.insertText("Balcony");
    await expect(noteState(octave)).toHaveText("Saved");
    await expect(note(octave)).toBeFocused();
    await inbox(2);
    await expect(rows(octave).first()).toContainText("Balcony");
    await octave.screenshot("ideas-replaced");
  });

  await test.step("a failed discard is tried again on the way out", async () => {
    await write(octave, "Garden plans");
    await failNotes(octave, true, "idea.remove");
    await note(octave).fill("");
    await expect(page.getByText("Not saved.", { exact: false })).toBeVisible();
    await failNotes(octave, false);
    await closeIdeas(octave);
    await openIdeas(octave);
    await inbox(2);
  });

  // Also when Octave quits while the cleared editor is open.
  await page.keyboard.press(add);
  await page.keyboard.insertText("Garden plans");
  await expect(noteState(octave)).toHaveText("Saved");
  await note(octave).fill("");
  await inbox(2);
  await octave.quit();

  const again = await lab.open("empty-ideas");
  await again.row("Octave", "Agent diagnostics").click();
  await openIdeas(again);
  await expect(rows(again)).toHaveText([/Balcony/, /Seed catalogue/]);
  await again.quit();
});

test("notes start a discussion once, stay after it closes, and start a new one again", async ({ lab }) => {
  let linkedWidth = 0;
  const octave = await lab.open("start");
  const { page } = octave;
  await openDiagnostics(octave);
  await openIdeas(octave);
  await write(octave, "Phone approvals\n\nI miss requests away from my desk.");
  await write(octave, "Unrelated thought");
  await write(octave, "Voice commands");
  const { connections } = await octave.controlAgent({ type: "stats" });
  const single = "Phone approvals\n\nI miss requests away from my desk.\n\nHelp me explore this idea.";

  await test.step("one note, only when explicitly started", async () => {
    await rows(octave).filter({ hasText: "Phone" }).getByRole("button").click();
    await octave.screenshot("54-ideas");
    await note(octave).focus();
    await page.keyboard.down("ControlOrMeta");
    for (let press = 0; press < 4; press += 1) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.up("ControlOrMeta");
    await expect(note(octave)).toBeFocused();
    await button(octave, "Start discussion").click();
    await expect(bubbles(octave)).toHaveText([single]);
    await expect(octave.message).toHaveValue("");
    await expect(octave.row("Octave", "Phone approvals")).toHaveAttribute("aria-current", "true");
    expect((await octave.controlAgent({ type: "stats" })).connections).toBe(connections + 1);
    await finishIdeaReply(octave);
  });

  await test.step("the note beside the discussion can change, and the sent words cannot", async () => {
    const pane = page.getByRole("complementary", { name: "Linked ideas" });
    await expect(pane).toHaveCount(0);
    await button(octave, "Linked idea").click();
    await pane.getByRole("textbox", { name: "Linked idea" }).fill("Phone approvals\n\nOnly when an agent is blocked.");
    await expect(pane.getByRole("status")).toHaveText("Saved");
    await expect(bubbles(octave)).toHaveText([single]);
    await paneSettled(page);
    const before = (await pane.boundingBox())!;
    const divider = page.getByRole("separator", { name: "Resize linked idea" });
    const place = (await divider.boundingBox())!;
    await page.mouse.move(place.x, 300);
    await page.mouse.down();
    await page.mouse.move(place.x - 80, 300, { steps: 4 });
    await page.mouse.up();
    await divider.press("ArrowLeft");
    await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(before.width + 80);
    // The actions of the header stay at its right edge.
    const header = (await page.locator(".conversation > header").boundingBox())!;
    const brief = (await button(octave, "Brief").boundingBox())!;
    expect(header.x + header.width - brief.x - brief.width).toBeLessThanOrEqual(24);
    await octave.screenshot("55-linked-note");
    // The width is still there after the pane was closed.
    const { width } = (await pane.boundingBox())!;
    await button(octave, "Close linked ideas").click();
    await button(octave, "Linked idea").click();
    expectNear((await pane.boundingBox())!.width, width);
    linkedWidth = width;
  });

  await test.step("closing keeps the note, and it leads to the closed discussion", async () => {
    await closeDiscussion(octave);
    await openIdeas(octave);
    await button(octave, "Explored 1").click();
    await expect(rows(octave)).toHaveText([/Phone approvals/]);
    await button(octave, "Inbox 3").click();
    await rows(octave).filter({ hasText: "Phone" }).getByRole("button").click();
    await expect(note(octave)).toHaveValue("Phone approvals\n\nOnly when an agent is blocked.");
    await expect(page.getByRole("region", { name: "Discussions" }).getByRole("button")).toHaveText(["Phone approvalsReopen"]);
  });

  await test.step("several notes go into one new discussion, also with two clicks", async () => {
    const voice = page.getByRole("checkbox", { name: "Select Voice commands" });
    await voice.focus();
    await expect(voice.locator("..")).toHaveCSS("opacity", "1");
    await voice.press("Space");
    await expect(voice).toBeChecked();
    await expect(note(octave)).toHaveValue("Phone approvals\n\nOnly when an agent is blocked.");
    await page.getByRole("checkbox", { name: "Select Phone approvals" }).check();
    const discuss = button(octave, "Discuss selected");
    // Not while the focus is in the idea.
    await note(octave).focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(note(octave)).toBeFocused();
    await page.getByRole("checkbox", { name: "Select Phone approvals" }).focus();
    await expect(discuss).toHaveAttribute("aria-keyshortcuts", /Enter$/);
    await octave.screenshot("56-selected");
    for (let press = 0; press < 2; press += 1) await page.keyboard.press("ControlOrMeta+Enter");
    await expect(bubbles(octave)).toHaveText(["Voice commands\n\n---\n\nPhone approvals\n\nOnly when an agent is blocked.\n\n---\n\nHelp me explore these ideas together."]);
    expect((await octave.controlAgent({ type: "stats" })).connections).toBe(connections + 2);
    const { discussions, ideas, runs } = await workspace(octave);
    expect(discussions.filter(({ homeProjectId }) => homeProjectId === fixtureIds.octave)).toHaveLength(3);
    expect(runs.filter(({ discussionId }) => ideas.links.some((link) => link.discussionId === discussionId))).toHaveLength(1);
    await expect(button(octave, "2 linked ideas")).toBeVisible();
    await finishIdeaReply(octave);
  });
  await octave.quit();

  const again = await lab.open("start");
  await again.row("Octave", "Voice commands").click();
  await button(again, "2 linked ideas").click();
  expectNear((await again.page.getByRole("complementary", { name: "Linked ideas" }).boundingBox())!.width, linkedWidth);
  await openIdeas(again);
  await rows(again).filter({ hasText: "Phone" }).getByRole("button").click();
  await expect(again.page.getByRole("region", { name: "Discussions" }).getByRole("button")).toHaveText(["Phone approvalsReopen", "Voice commands"]);
  // The earlier discussion still has the words it was sent with.
  await again.page.getByRole("region", { name: "Discussions" }).getByRole("button").first().click();
  await expect(bubbles(again)).toHaveText([single]);
  expect((await again.controlAgent({ type: "stats" })).connections).toBe(0);
  await again.quit();
});

test("without an agent the notes wait as a draft, also after a restart", async ({ lab }) => {
  const octave = await lab.open("failed");
  const text = "Voice commands\n\nHelp me explore this idea.";
  await openDiagnostics(octave);
  await openIdeas(octave);
  await write(octave, "Voice commands");
  const { connections } = await octave.controlAgent({ type: "stats" });

  await test.step("the agent is gone", async () => {
    await octave.controlAgent({ type: "set-available", backendId: "sample", isAvailable: false });
    await button(octave, "Start discussion").click();
    await expect(octave.message).toHaveValue(text);
    await expect(bubbles(octave)).toHaveCount(0);
    await expect(octave.page.getByRole("status").filter({ hasText: "Not available right now" })).toBeVisible();
    await expect(octave.page.getByRole("alert")).toHaveText("Not sent yet. Your notes are in the draft.");
    await octave.screenshot("57-failed-start");
  });
  await test.step("a new discussion does not take the place of the waiting one", async () => {
    await octave.message.fill("");
    await button(octave, "New discussion").first().click();
    await octave.page.getByRole("button", { name: "Create discussion", exact: true }).click();
    expect((await workspace(octave)).discussions.filter(({ title }) => title === "New discussion")).toHaveLength(2);
    // The newest is at the top of the list.
    await octave.row("Octave", "New discussion").last().click();
    await octave.message.fill(text);
  });
  await test.step("nobody has chosen an agent", async () => {
    await octave.controlAgent({ type: "set-available", backendId: "sample", isAvailable: true });
    await octave.page.evaluate(() => (globalThis as unknown as Window).octave.saveDefaultAgent(null));
    await openIdeas(octave);
    // It is still open from before.
    await expect(note(octave)).toHaveValue("Voice commands");
    await button(octave, "Start discussion").click();
    await expect(octave.message).toHaveValue(text);
    await expect(octave.page.getByText("Choose a model to send")).toBeVisible();
    expect((await octave.controlAgent({ type: "stats" })).connections).toBe(connections);
  });
  await octave.quit();

  const again = await lab.open("failed");
  await again.row("Octave", "New discussion").first().click();
  await expect(again.message).toHaveValue(text);
  await chooseModel(again.page, "Model for this discussion", "Brief");
  await expect(field(again.page, "Model for this discussion")).toHaveText("Brief");
  await again.message.press("ControlOrMeta+Enter");
  await expect(bubbles(again)).toHaveText([text]);
  await expect(again.message).toHaveValue("");

  // The hint about the draft goes away with the draft.
  await finishIdeaReply(again);
  await again.controlAgent({ type: "set-available", backendId: "sample", isAvailable: true });
  await openIdeas(again);
  await rows(again).first().getByRole("button").click();
  await button(again, "Start discussion").click();
  await expect(again.page.getByRole("alert")).toHaveText("Not sent yet. Your notes are in the draft.");
  await chooseModel(again.page, "Model for this discussion", "Brief");
  await expect(field(again.page, "Model for this discussion")).toHaveText("Brief");
  await again.message.press("ControlOrMeta+Enter");
  await expect(bubbles(again)).toHaveText([text]);
  await expect(again.page.getByRole("alert")).toHaveCount(0);
  await again.row("Octave", "Voice commands").first().click();
  await expect(button(again, "Linked idea")).toBeVisible();
  await again.quit();
});

test("messages that put something off become suggestions to review", async ({ lab }) => {
  const octave = await lab.open("suggest");
  await openDiagnostics(octave);
  await expect(button(octave, /suggestion/)).toHaveCount(0);
  await send(octave, "Decision: keep the project name visible. At some point we could also support voice commands.");
  await send(octave, "We could show the cost per project later.\nMaybe a table here.");
  await send(octave, "Maybe support voice commands later. Group notes by theme, maybe later.");
  await octave.message.fill("Do not lose this");

  await test.step("the count is only in Ideas, and nothing is chosen", async () => {
    await expect(button(octave, /suggestion/i)).toHaveCount(0);
    await octave.screenshot("57-chat-pending");
    await openIdeas(octave);
    await button(octave, "3 suggestions").click();
    await expect(button(octave, "3 suggestions")).toHaveAttribute("aria-pressed", "true");
    await search(octave).fill("voice");
    await expect(suggestions(octave).getByRole("checkbox")).toHaveCount(1);
    await button(octave, /^Explored/).click();
    await expect(suggestions(octave)).toHaveCount(0);
    await octave.screenshot("57-explored");
    await button(octave, "3 suggestions").click();
    await expect(search(octave)).toHaveValue("");
    await expect(suggestions(octave).getByRole("list", { name: "To review" }).getByRole("checkbox")).toHaveCount(3);
    for (const box of await suggestions(octave).getByRole("checkbox").all()) await expect(box).not.toBeChecked();
    await expect(suggestions(octave).getByRole("button", { name: "Save idea", exact: true })).toBeDisabled();
  });

  await test.step("the evidence leads to the words, and the choice stays", async () => {
    const voice = suggestion(octave, "Support voice commands.");
    await voice.getByRole("checkbox").check();
    await expect(voice.locator("summary")).toContainText("You");
    await octave.page.screenshot({path:"test-reports/screenshots/ideas-collapsed.png", animations:"disabled", scale:"css"});
    await voice.getByText("Where this was said · 2 passages").click();
    await expect(voice.locator("blockquote")).toHaveText(["At some point we could also support voice commands.", "Maybe support voice commands later."]);
    await octave.screenshot("58-suggestions");
    await octave.page.screenshot({path:"test-reports/screenshots/ideas-expanded.png", animations:"disabled", scale:"css"});
    await voice.getByRole("button", { name: "Agent diagnostics" }).first().click();
    await expect(suggestions(octave)).toHaveCount(0);
    await expect.poll(() => marked(octave)).toEqual(["At some point we could also support voice commands."]);
    await expect(octave.message).toHaveValue("Do not lose this");
    await openIdeas(octave);
    await button(octave, "3 suggestions").click();
    await expect(suggestion(octave, "Support voice commands.").getByRole("checkbox")).toBeChecked();
  });

  await test.step("one is dismissed, taken back and dismissed again", async () => {
    await button(octave, "Dismiss Group notes by theme").click();
    await button(octave, "Undo dismissing Group notes by theme").click();
    await expect(suggestion(octave, "Group notes by theme")).toBeVisible();
    await button(octave, "Dismiss Group notes by theme").click();
    await octave.screenshot("59-dismissed");
  });

  await test.step("each chosen one becomes its own note, and the rest waits", async () => {
    await suggestions(octave).getByRole("button", { name: "Save idea", exact: true }).click();
    await expect(suggestions(octave).getByText("1 idea saved to Inbox.")).toBeVisible();
    await button(octave, "Dismiss Show the cost per project").click();
    await expect(suggestions(octave).getByText("Nothing to review.")).toBeVisible();
    await button(octave, /^Inbox/).click();
    await button(octave, "0 suggestions").click();
    await octave.screenshot("59-empty");
    await suggestions(octave).getByText("Dismissed earlier · 2").click();
    await button(octave, "Undo dismissing Show the cost per project").click();
    await expect(button(octave, "1 suggestion")).toHaveAttribute("aria-pressed", "true");
    await button(octave, "Dismiss Show the cost per project").click();
    await expect(suggestions(octave).getByText("Dismissed earlier · 1")).toBeVisible();
    await button(octave, "Undo dismissing Show the cost per project").click();
    await closeIdeas(octave);
  });

  await test.step("another project sees none of it, and the same thought does not come back", async () => {
    await octave.row("OES", "Passenger types").click();
    await openIdeas(octave);
    await expect(button(octave, "0 suggestions")).toBeVisible();
    await closeIdeas(octave);
    await octave.row("Octave", "Agent diagnostics").click();
    await send(octave, "Later we could support voice commands. At some point we could group notes by theme.");
    await openIdeas(octave);
    await expect(button(octave, "1 suggestion")).toBeVisible();
    await closeIdeas(octave);
    await send(octave, "Park this: a printable summary");
    await openIdeas(octave);
    await expect(button(octave, "2 suggestions")).toBeVisible();
    await closeIdeas(octave);
  });
  await octave.quit();

  const again = await lab.open("suggest");
  await again.row("Octave", "Agent diagnostics").click();
  await openIdeas(again);
  await expect(rows(again)).toHaveText([/Support voice commands/]);
  await button(again, "2 suggestions").click();
  await suggestions(again).getByText("Dismissed earlier · 1").click();
  await button(again, "Undo dismissing Group notes by theme").click();
  await expect(suggestions(again).getByRole("checkbox")).toHaveCount(3);
  for (const name of ["Show the cost per project", "A printable summary", "Group notes by theme"]) await suggestion(again, name).getByRole("checkbox").check();
  await again.screenshot("60-save-three");
  await expect(suggestions(again).getByRole("button", { name: "Save 3 ideas" })).toHaveAttribute("aria-keyshortcuts", /Enter$/);
  await again.page.keyboard.press("ControlOrMeta+Enter");
  await expect(suggestions(again).getByText("3 ideas saved to Inbox.")).toBeVisible();
  await expect(suggestions(again).getByText("Nothing to review.")).toBeVisible();
  await button(again, /^Inbox/).click();
  await again.screenshot("60-inbox");
  await expect(rows(again)).toHaveCount(4);
  await expect(button(again, "0 suggestions")).toBeVisible();
  await rows(again).filter({ hasText: "printable" }).getByRole("button").click();
  await note(again).fill("A printable summary for the weekly review");
  await expect(rows(again).filter({ hasText: "weekly review" })).toHaveCount(1);
  await expect(rows(again).filter({ hasText: "cost" })).toHaveCount(1);
  await again.quit();
});

test("a handoff takes a linked note on request, and the file has nothing else", async ({ lab }) => {
  const octave = await lab.open("export");
  const { page } = octave;
  await openDiagnostics(octave);
  await openIdeas(octave);
  await write(octave, "Unrelated secret plan");
  await write(octave, "Voice commands\n\nHands are busy.");
  await write(octave, "Phone approvals");
  for (const name of ["Voice commands", "Phone approvals"]) await page.getByRole("checkbox", { name: `Select ${name}` }).check();
  await button(octave, "Discuss selected").click();
  await expect(bubbles(octave)).toHaveCount(1);
  await finishIdeaReply(octave);
  // Saved from this discussion, but it did not start it.
  await button(octave, "Save idea").click();
  await page.keyboard.type("Tangent for another day");
  await page.keyboard.press("ControlOrMeta+Enter");

  await button(octave, "Discussion menu").click();
  await button(octave, "Decisions & brief history").click();
  const preview = page.getByLabel("Brief preview");
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  const goal = page.getByRole("textbox", { name: "Goal" });
  await expect(preview).not.toContainText("Hands are busy");
  await expect(page.getByRole("group", { name: /Linked ideas/ }).getByRole("button")).toHaveCount(2);
  await goal.fill("My own goal, typed before.");
  await button(octave, "Add to goal: Voice commands").click();
  await expect(goal).toHaveValue("My own goal, typed before.\n\nVoice commands\n\nHands are busy.");
  await expect(button(octave, "In the goal: Voice commands")).toBeDisabled();
  await goal.press("End");
  await octave.screenshot("61-handoff");

  const target = join(lab.root, "brief.md");
  await octave.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, target);
  await button(octave, "Save as…").click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" }).last()).toBeVisible();
  const saved = readFileSync(target, "utf8");
  expect(saved).toContain("## Goal\n\nMy own goal, typed before.\n\nVoice commands\n\nHands are busy.\n");
  // The title comes from the first note. The second note itself was left out.
  for (const absent of ["Unrelated secret plan", "Tangent for another day", "Help me explore", "/Users"]) expect(saved).not.toContain(absent);
  expect(saved.replace(/^# .*\n/, "")).not.toContain("Phone approvals");
  await octave.quit();

  const again = await lab.open("export");
  await again.row("Octave", "Phone approvals").click();
  await button(again, "Discussion menu").click();
  await button(again, "Decisions & brief history").click();
  await again.page.getByRole("button", { name: "Edit brief" }).click();
  await expect(again.page.getByRole("textbox", { name: "Goal" })).toHaveValue("My own goal, typed before.\n\nVoice commands\n\nHands are busy.");
  await again.quit();
});

test("a profile from before Ideas opens with everything, and its old messages are reviewed", async ({ lab }) => {
  const old = new DatabaseSync(join(prepareProfile(lab.settings("upgrade").profile).data, "octave.db"));
  for (const sql of migrations.slice(0, 7)) old.exec(sql);
  old.exec(`PRAGMA user_version = 7;
    INSERT INTO projects (id, name, color, position) VALUES ('p', 'Reginald', '#c96f4a', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'Fares', 'p', 0);
    INSERT INTO drafts VALUES ('d', 'half a thought');
    INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, origin, agent) VALUES ('r', 'd', 's', 'c', 'completed', 'user', '{"backendId":"sample","modelId":null,"thinkingId":null}');
    INSERT INTO entries VALUES (1, 'e', 'd', 'r', 'user', 'Is it done?'), (2, 'f', 'd', 'r', 'agent', 'Yes. We could **cache** the fares per day later.')`);
  old.close();

  const octave = await lab.open("upgrade", { scenario: "empty" });
  await expect(octave.message).toHaveValue("half a thought");
  await expect(octave.reply).toHaveText("Yes. We could cache the fares per day later.");
  await openIdeas(octave);
  await button(octave, "1 suggestion").click();
  await suggestion(octave, "Cache the fares per day").getByText("Where this was said").click();
  await suggestions(octave).getByRole("button", { name: /^Fares/ }).click();
  await expect.poll(() => marked(octave)).toEqual(["We could cache the fares per day later."]);
  await octave.quit();
});

test("the smallest window has room for everything", async ({ lab }) => {
  const octave = await lab.open("narrow");
  const { page } = octave;
  await openDiagnostics(octave);
  await send(octave, "We could support voice commands later.");
  await resize(octave, 760, 480);
  const isInside = (selector: string) =>
    page.locator(selector).evaluate((element: any) => element.scrollWidth <= element.clientWidth && [...element.querySelectorAll("button")].every((child: any) => child.getBoundingClientRect().right <= (globalThis as any).innerWidth));
  await expect.poll(() => isInside(".conversation > header")).toBe(true);
  await octave.screenshot("62-narrow-chat");
  await openIdeas(octave);
  await button(octave, "1 suggestion").click();
  await octave.screenshot("63-narrow-suggestions");
  await suggestion(octave, "Support voice commands").getByRole("checkbox").check();
  await suggestions(octave).getByRole("button", { name: "Save idea", exact: true }).click();
  await expect(button(octave, "0 suggestions")).toHaveAttribute("aria-pressed", "true");
  await button(octave, /^Inbox/).click();
  await expect.poll(() => isInside("dialog.ideas")).toBe(true);
  await octave.screenshot("64-narrow-ideas");
  await closeIdeas(octave);
  await button(octave, "Linked idea").click();
  await expect(page.getByRole("complementary", { name: "Linked ideas" })).toBeInViewport();
  await octave.screenshot("65-narrow-note");
  await octave.quit();
});

test("a lost core says that words are not saved, and keeps them on screen", async ({ lab }) => {
  const octave = await lab.open("lost");
  await openDiagnostics(octave);
  await openIdeas(octave);
  await write(octave, "Kept");
  await octave.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", () => Promise.reject(new Error("Lost")));
  });
  await note(octave).press("End");
  await octave.page.keyboard.type(" and more");
  await expect(octave.page.getByRole("alert").filter({ hasText: "Not saved." })).toBeVisible();
  await closeIdeas(octave);
  await openIdeas(octave);
  await expect(note(octave)).toHaveValue("Kept and more");
  await button(octave, "Start discussion").click();
  await expect(note(octave)).toBeVisible();
  await octave.quit();
});

test("words that could not be saved are not lost, and never sent in an old version", async ({ lab }) => {
  const octave = await lab.open("unsaved");
  const { page } = octave;
  await openDiagnostics(octave);
  const modal = page.getByRole("dialog", { name: "New idea" });
  const capture = modal.getByRole("textbox");
  const notSaved = page.getByRole("alert").filter({ hasText: "Your idea is not saved." });

  await test.step("an idea that was not saved stays in the modal, and is saved once when it is tried again", async () => {
    await failNotes(octave, true, "idea.capture");
    await button(octave, "Save idea").click();
    await expect(capture).toBeFocused();
    await page.keyboard.type("Compare two runs");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(modal.getByRole("alert")).toHaveText("Your idea is not saved. Try again.");
    await expect(capture).toHaveValue("Compare two runs");
    await shot(octave, "quick-idea-failed");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await notSaved.getByRole("button", { name: "Try again" }).click();
    await expect(capture).toHaveValue("Compare two runs");
    await failNotes(octave, false);
    await modal.getByRole("button", { name: "Save idea" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(notSaved).toHaveCount(0);
    await expect(page.getByText("Saved to Ideas.")).toBeVisible();
    expect((await workspace(octave)).ideas.notes.map(({ text }) => text)).toEqual(["Compare two runs"]);
  });

  await test.step("selected notes are sent only with their last words", async () => {
    await openIdeas(octave);
    await rows(octave).first().getByRole("button").click();
    await failNotes(octave, true);
    await note(octave).fill("Compare three runs");
    await page.getByRole("checkbox", { name: "Select Compare two runs" }).check();
    await button(octave, "Discuss selected").click();
    await expect(page.getByRole("alert").filter({ hasText: "nothing was sent" })).toBeVisible();
    await failNotes(octave, false);
    await button(octave, "Discuss selected").click();
    await expect(bubbles(octave)).toHaveText(["Compare three runs\n\nHelp me explore this idea."]);
  });
  await octave.quit();
});

test("the pane follows a saved passage, and Undo closes it", async ({ lab }) => {
  const octave = await lab.open("beside");
  const { page } = octave;
  await openDiagnostics(octave);
  await send(octave, "What do we keep?");
  const pane = page.getByRole("complementary", { name: "Linked ideas" });
  const savePassage = async () => {
    await octave.reply.last().click({ clickCount: 3 });
    await page.getByRole("dialog", { name: "Passage comment" }).getByRole("button", { name: "Save idea" }).click();
    await expect(page.getByText("Saved to Ideas.")).toBeVisible();
  };
  await savePassage();
  await button(octave, "Linked idea").click();
  await expect(pane.getByRole("textbox")).toHaveValue(wholeReply);
  await button(octave, "Undo").click();
  await expect(pane).toHaveCount(0);
  await savePassage();
  // Typing in the middle keeps the cursor there.
  await pane.getByRole("textbox").press("ControlOrMeta+ArrowUp");
  await page.keyboard.type("Oh, ");
  await expect(pane.getByRole("textbox")).toHaveValue(`Oh, ${wholeReply}`);
  await expect.poll(async () => (await workspace(octave)).ideas.notes.filter(({ isRemoved }) => !isRemoved).map(({ text }) => text)).toEqual([`Oh, ${wholeReply}`]);
  await octave.quit();
});

test("the quick idea keeps one draft for each project, and saves only on submit", async ({ lab }) => {
  const octave = await lab.open("quick");
  const { page } = octave;
  const modal = page.getByRole("dialog", { name: "New idea" });
  const text = modal.getByRole("textbox");
  const project = modal.getByRole("combobox", { name: "Project" });
  const save = page.locator(".idea-tools").getByRole("button", { name: "Save idea" });
  const closed = () => expect(page.locator("dialog")).toHaveCount(0);
  const saved = async () => (await workspace(octave)).ideas.notes.filter(({ isRemoved }) => !isRemoved).map(({ text, projectId, sources }) => ({ text, projectId, sources }));
  const choose = async (name: string) => {
    await project.click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await resize(octave, 1280, 800);
  await openDiagnostics(octave);
  await octave.message.fill("And keep the failed checks at the top, because");

  await test.step("it opens over a half-written message, without the selected words", async () => {
    await octave.message.evaluate((field: any) => field.setSelectionRange(4, 8));
    await page.keyboard.press("ControlOrMeta+i");
    await expect(text).toBeFocused();
    await expect(text).toHaveValue("");
    await expect(project).toHaveText("Octave");
    await expect(modal.getByRole("button", { name: "Save idea" })).toBeDisabled();
    await expect(modal).toHaveCSS("opacity", "1");
    await shot(octave, "quick-idea-empty");
    const box = (await modal.boundingBox())!;
    // In the middle, and well inside of the window.
    expectNear(box.x + box.width / 2, 640, 2);
    expect(box.y).toBeGreaterThan(0);
    await expect(modal).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Tab");
    await expect(modal.getByRole("button", { name: "Attach" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(modal.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(modal.getByRole("button", { name: "Close" })).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.type("   ");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(modal).toBeVisible();
    await page.keyboard.press("Escape");
    await closed();
    await expect(save.getByText("Draft")).toHaveCount(0);
    await expect(octave.message).toHaveValue("And keep the failed checks at the top, because");
    await expect(octave.message).toBeFocused();
    expect(await octave.message.evaluate((field: any) => [field.selectionStart, field.selectionEnd])).toEqual([4, 8]);
    expect(await saved()).toEqual([]);
  });

  await test.step("every way to close keeps the draft for the whole project", async () => {
    await save.click();
    await page.keyboard.type("Group checks by result");
    await expect(modal.getByText("Paste or drop files")).toBeVisible();
    await shot(octave, "quick-idea-draft");
    await page.keyboard.press("Escape");
    await closed();
    await expect(save.getByText("Draft")).toBeVisible();
    await expect(page.getByText("Saved to Ideas")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await shot(octave, "quick-idea-draft-sign");
    for (const close of [() => modal.getByRole("button", { name: "Close" }).click(), () => page.mouse.click(20, 700)]) {
      await page.keyboard.press("ControlOrMeta+i");
      await expect(text).toHaveValue("Group checks by result");
      await close();
      await closed();
    }
    expect(await saved()).toEqual([]);
    await octave.row("Octave", "Agent diagnostics").click();
    await page.keyboard.press("ControlOrMeta+n");
    await page.getByRole("dialog", { name: "New discussion" }).getByLabel("First message").fill("Another discussion");
    await page.keyboard.press("ControlOrMeta+i");
    // In this dialog, the key still changes the mode.
    await expect(page.getByLabel("Implementation goal")).toBeVisible();
    await expect(modal).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+i");
    await page.keyboard.press("ControlOrMeta+Enter");
    await closed();
    await expect(page.locator(".conversation > header")).toContainText("Another discussion");
    await expect(save.getByText("Draft")).toBeVisible();
    await octave.row("OES", "Passenger types").click();
    await expect(save.getByText("Draft")).toHaveCount(0);
  });

  await test.step("another project shows its own draft, and the idea goes only there", async () => {
    await page.keyboard.press("ControlOrMeta+i");
    await expect(project).toHaveText("OES");
    await expect(text).toHaveValue("");
    await page.keyboard.type("Fares by day");
    await choose("Octave");
    await expect(text).toHaveValue("Group checks by result");
    await choose("OES");
    await expect(text).toHaveValue("Fares by day");
    await choose("Octave");
    await modal.getByRole("button", { name: "Save idea" }).click();
    await closed();
    expect(await saved()).toEqual([{ text: "Group checks by result", projectId: fixtureIds.octave, sources: [] }]);
    await expect(page.getByText("Saved to Ideas in Octave.")).toBeVisible();
    await expect(save.getByText("Draft")).toBeVisible();
    await expect(button(octave, "Linked idea")).toHaveCount(0);
    await button(octave, "Open").click();
    await expect(dialog(octave).locator(".home")).toHaveText("Octave");
    await expect(note(octave)).toHaveValue("Group checks by result");
  });

  await test.step("in Ideas, the key starts an idea in the list", async () => {
    await expect(button(octave, "New idea")).toHaveAttribute("aria-keyshortcuts", /\+I$/);
    await page.keyboard.press("ControlOrMeta+Shift+n");
    await expect(note(octave)).toHaveValue("Group checks by result");
    await page.keyboard.press("ControlOrMeta+i");
    await expect(note(octave)).toHaveValue("");
    await expect(note(octave)).toBeFocused();
    await expect(modal).toHaveCount(0);
    await shot(octave, "quick-idea-ideas-page");
    await closeIdeas(octave);
  });

  await test.step("outside of discussions, the line appears briefly at the bottom", async () => {
    await page.locator(".project-link", { hasText: "OES" }).click();
    const heading = page.locator("main");
    await expect(heading).toBeVisible();
    await page.keyboard.press("ControlOrMeta+i");
    await expect(project).toHaveText("OES");
    await expect(text).toHaveValue("Fares by day");
    await page.keyboard.press("ControlOrMeta+Enter");
    await closed();
    const line = page.locator(".idea-notice");
    await expect(line).toContainText("Saved to Ideas.");
    await shot(octave, "quick-idea-outside");
    await line.getByRole("button", { name: "Undo" }).hover();
    await page.waitForTimeout(7000);
    await expect(line).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(line).toHaveCount(0, { timeout: 9000 });
    expect((await saved()).map(({ text }) => text)).toEqual(["Group checks by result", "Fares by day"]);
  });

  await octave.row("OES", "Passenger types").click();
  await page.keyboard.press("ControlOrMeta+i");
  await page.keyboard.type("After a restart");
  await page.keyboard.press("Escape");
  await closed();
  await octave.quit();

  const again = await lab.open("quick");
  await again.row("OES", "Passenger types").click();
  await expect(again.page.locator(".idea-tools b")).toHaveText("Draft");
  await again.page.keyboard.press("ControlOrMeta+i");
  const field = again.page.getByRole("dialog", { name: "New idea" }).getByRole("textbox");
  await expect(field).toHaveValue("After a restart");
  expect(await field.evaluate((element: any) => element.selectionStart)).toBe(15);
  await field.fill("");
  await again.page.keyboard.press("Escape");
  await expect(again.page.locator(".idea-tools b")).toHaveCount(0);
  await again.quit();
});

test("a jump that did not happen does not move the discussion later", async ({ lab }) => {
  const octave = await lab.open("late", { scenario: "long-history" });
  const { page } = octave;
  await page.evaluate(
    ([discussionId, projectId]) => (globalThis as unknown as Window).octave.ideas.save("idea-far", projectId!, "From long ago", { discussionId: discussionId!, entryId: `${discussionId}-turn-3-reply`, quote: "Sample answer 3.", start: 0 }),
    [fixtureIds.checkout, fixtureIds.oes],
  );
  await octave.row("OES", "Passenger types").click();
  await octave.permission.or(page.getByTestId("reply-text").last()).first().waitFor();
  await octave.deliver(6);
  await button(octave, "Deny").click();
  await octave.deliver(2);
  await expect(page.getByTestId("reply-text").last()).toContainText("Understood.");
  await closeDiscussion(octave);
  // Settings also lists OES without an open discussion.
  await openProject(octave);
  await expect(page.locator("dialog")).toHaveCount(0);
  await button(octave, "OES ideas").click();
  await rows(octave).first().getByRole("button").click();
  await failNotes(octave, true, "discussion.reopen");
  await page.getByRole("region", { name: "Where it came from" }).getByRole("button").click();
  await expect(page.getByRole("alert").filter({ hasText: "That change was not saved." })).toBeVisible();
  await failNotes(octave, false);
  await closeIdeas(octave);
  await openProject(octave);
  await button(octave, "History").click();
  await page.getByRole("region", { name: "History", exact: true }).getByRole("button", { name: "Passenger types" }).click();
  await button(octave, "Reopen Passenger types").click();
  await expect(page.getByTestId("reply-text").last()).toBeInViewport();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("reply-text").last()).toBeInViewport();
  expect(await marked(octave)).toEqual([]);
  await octave.quit();
});

async function openProject(octave: Instance) {
  // The one before can still be fading out.
  await expect(octave.page.locator("dialog")).toHaveCount(0);
  await octave.page.locator(".open-settings").click();
  await octave.page.getByRole("button", { name: "Projects", exact: true }).click();
  await octave.page.getByRole("dialog").getByRole("button", { name: /^OES/ }).click();
}

test("a note that does not fit into the goal cannot break the handoff", async ({ lab }) => {
  const octave = await lab.open("long-goal");
  const { page } = octave;
  await openDiagnostics(octave);
  await openIdeas(octave);
  await write(octave, `Long note\n${"x".repeat(50_000)}`);
  await button(octave, "Start discussion").click();
  await expect(bubbles(octave)).toHaveCount(1);
  await button(octave, "Discussion menu").click();
  await button(octave, "Decisions & brief history").click();
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  const goal = page.getByRole("textbox", { name: "Goal" });
  await expect(button(octave, "Add to goal: Long note")).toBeEnabled();
  await goal.fill("y".repeat(60_000));
  await expect(button(octave, "Too long to add: Long note")).toBeDisabled();
  await goal.fill("Short");
  await button(octave, "Add to goal: Long note").click();
  await expect(goal).toHaveValue(/^Short\n\nLong note\nx+$/);
  await octave.quit();
});

test("project headings open independent Ideas inboxes", async ({ lab }) => {
  const octave = await lab.open("inboxes");
  const { page } = octave;
  await openDiagnostics(octave);
  const first = button(octave, "Octave ideas");
  const second = button(octave, "OES ideas");
  await octave.message.hover();
  await expect(first).toHaveCSS("opacity", "0");
  await octave.row("Octave", "Agent diagnostics").hover();
  await expect(first).toHaveCSS("opacity", "1");
  await first.click();
  await write(octave, "Pin a reply beside the composer\nKeep a useful answer in sight while writing a follow-up.");
  await write(octave, "Quick capture from anywhere\nA tiny shortcut to jot something down without leaving the current conversation.");
  await write(octave, "Jump back to the last file I reviewed\nRemember the file and scroll position when I switch between discussions.");
  await page.getByRole("searchbox").fill("composer");
  await closeIdeas(octave);
  await button(octave, "OES menu").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(second).toBeFocused();
  await expect(second).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(dialog(octave).locator(".home")).toHaveText("OES");
  await expect(rows(octave)).toHaveText([/New idea/]);
  await write(octave, "Share a trail");
  await closeIdeas(octave);
  await first.click();
  await expect(dialog(octave).locator(".home")).toHaveText("Octave");
  await expect(page.getByRole("searchbox")).toHaveValue("composer");
  await expect(rows(octave)).toHaveCount(1);
  await page.getByRole("searchbox").fill("");
  await expect(rows(octave)).toHaveCount(3);
  await expect(notes(octave)).not.toContainText("Share a trail");
  await octave.screenshot("ideas-inbox");
  await octave.quit();
});

test("Ideas comes back as it was left", async ({ lab }) => {
  const octave = await lab.open("return");
  const { page } = octave;
  const body = page.locator(".ideas-list");
  const words = search(octave);
  const row = (name: string) => rows(octave).filter({ hasText: name });
  const scrollTop = () => body.evaluate((element) => element.scrollTop);
  const scrollTo = (top: number) => body.evaluate((element, to) => element.scrollTo(0, to), top);
  /** From the top of the visible part. */
  const placeOf = async (name: string) => (await row(name).boundingBox())!.y - (await body.boundingBox())!.y;
  /** Like another window would, so the page does not take part. */
  const save = (id: string, text: string) => page.evaluate(([id, text]) => (globalThis as unknown as Window).octave.ideas.save(id!, "project-octave", text!, null), [id, text]);
  const remove = (id: string) => page.evaluate((id) => (globalThis as unknown as Window).octave.ideas.remove(id, false), id);
  const leave = () => closeIdeas(octave);
  const name = (index: number) => `Garden bed ${String(index).padStart(2, "0")}`;

  await openDiagnostics(octave);
  for (let index = 1; index <= 40; index++) await save(`bed-${index}`, `${name(index)}\nWhat grows here`);
  await save("other", "Something else");
  await openIdeas(octave);
  await expect(rows(octave)).toHaveCount(41);

  await test.step("filter, search, open note and position return, also with the note far away", async () => {
    await words.fill("garden");
    await expect(rows(octave)).toHaveCount(40);
    await row(name(38)).getByRole("button").click();
    await expect(note(octave)).toBeFocused();
    for (const top of [1200, 90]) {
      await scrollTo(top);
      await octave.screenshot(`ideas-left-${top}`);
      await leave();
      await openIdeas(octave);
      await expect.poll(scrollTop).toBe(top);
      await expect(words).toHaveValue("garden");
      await expect(rows(octave)).toHaveCount(40);
      await expect(note(octave)).toHaveValue(`${name(38)}\nWhat grows here`);
      // Keys must not go into a note that nobody looks at.
      await expect(words).toBeFocused();
      await octave.screenshot(`ideas-returned-${top}`);
    }
    // A note below the visible part.
    await row(name(5)).getByRole("button").click();
    await scrollTo(200);
    await leave();
    await openIdeas(octave);
    expect(await scrollTop()).toBe(200);
    await expect(note(octave)).toHaveValue(`${name(5)}\nWhat grows here`);
  });

  await test.step("each project has its own view", async () => {
    await leave();
    await button(octave, "OES ideas").click();
    await expect(words).toHaveValue("");
    await expect(rows(octave)).toHaveText([/New idea/]);
    await button(octave, /^Explored/).click();
    await leave();
    await button(octave, "Octave ideas").click();
    await expect(words).toHaveValue("garden");
    expect(await scrollTop()).toBe(200);
    await leave();
    await button(octave, "OES ideas").click();
    await expect(button(octave, /^Explored/)).toHaveAttribute("aria-pressed", "true");
    await leave();
    await button(octave, "Octave ideas").click();
  });

  await test.step("the same notes stay in view when others come and go", async () => {
    await settled(octave);
    await scrollTo(1000);
    const [first, second] = await Promise.all([20, 19].map((index) => placeOf(name(index))));
    await leave();
    for (const id of ["a", "b", "c"]) await save(`new-${id}`, `New garden ${id}`);
    await openIdeas(octave);
    expect(Math.abs(await placeOf(name(20)) - first!)).toBeLessThan(1);
    expect(Math.abs(await placeOf(name(19)) - second!)).toBeLessThan(1);
    const edge = (await body.boundingBox())!.y;
    const top = await rows(octave).evaluateAll((items, edge) => items.findIndex((item) => item.getBoundingClientRect().bottom > edge), edge);
    const names = await rows(octave).locator("b").allTextContents();
    await leave();
    await remove(`bed-${Number(names[top]!.slice(-2))}`);
    await openIdeas(octave);
    const place = await placeOf(names[top + 1]!);
    expect(place).toBeGreaterThanOrEqual(-1);
    expect(place).toBeLessThan(60);
    await scrollTo(0);
    await leave();
    await save("newest", "Newest garden");
    await openIdeas(octave);
    expect(await scrollTop()).toBe(0);
    await expect(rows(octave).first()).toContainText("Newest garden");
  });

  await test.step("the neighbor of a note that was deleted meanwhile is selected", async () => {
    await expect(note(octave)).toHaveValue(`${name(5)}\nWhat grows here`);
    await leave();
    await remove("bed-5");
    await openIdeas(octave);
    await expect(note(octave)).toHaveValue(`${name(4)}\nWhat grows here`);
  });

  await test.step("a new idea returns only with words, and starts at the top", async () => {
    await scrollTo(700);
    await button(octave, "New idea").click();
    expect(await scrollTop()).toBe(0);
    await leave();
    await openIdeas(octave);
    await expect(note(octave)).not.toHaveValue("");
    await expect(rows(octave).filter({ hasText: "New idea" })).toHaveCount(0);
    await write(octave, "Compost");
    await leave();
    await openIdeas(octave);
    await expect(note(octave)).toHaveValue("Compost");
    await scrollTo(700);
    await button(octave, /^Inbox/).click();
    expect(await scrollTop()).toBe(0);
  });

  await test.step("words that were not saved return as well", async () => {
    await failNotes(octave, true);
    await button(octave, "New idea").click();
    await page.keyboard.insertText("Offline thought");
    await expect(page.getByText("Not saved.", { exact: false })).toBeVisible();
    await leave();
    await openIdeas(octave);
    await expect(note(octave)).toHaveValue("Offline thought");
    await failNotes(octave, false);
    await button(octave, "Try again").click();
    await expect(noteState(octave)).toHaveText("Saved");
  });

  await test.step("a note opened from a discussion is shown in spite of the search", async () => {
    await button(octave, /^Inbox/).click();
    await row(name(1)).getByRole("button").click();
    await button(octave, "Start discussion").click();
    await expect(bubbles(octave)).toHaveCount(1);
    await openIdeas(octave);
    await words.fill("compost");
    await leave();
    await button(octave, /Linked idea/).click();
    await button(octave, "Open in Ideas").click();
    await expect(words).toHaveValue("");
    await expect(note(octave)).toHaveValue(`${name(1)}\nWhat grows here`);
    await expect(note(octave)).toBeInViewport();
    await expect(note(octave)).toBeFocused();
  });

  await test.step("a shorter list shows its end", async () => {
    await words.fill("");
    await scrollTo(100_000);
    await leave();
    for (let index = 1; index <= 25; index++) await remove(`bed-${index}`);
    await openIdeas(octave);
    expect(await body.evaluate((element) => Math.round(element.scrollHeight - element.scrollTop - element.clientHeight))).toBe(0);
    await expect(rows(octave).last()).toBeInViewport();
    await octave.screenshot("ideas-shorter");
  });
  await octave.quit();

  const again = await lab.open("return");
  await openIdeas(again);
  await expect(button(again, /^Inbox/)).toHaveAttribute("aria-pressed", "true");
  await expect(again.page.getByRole("searchbox", { name: "Search ideas" })).toHaveValue("");
  await expect(note(again)).toHaveValue(/./);
  expect(await again.page.locator(".ideas-list").evaluate((element) => element.scrollTop)).toBe(0);
  await again.quit();
});

test("suggestions come back where they were, with their passages open", async ({ lab }) => {
  const octave = await lab.open("return-suggestions");
  const { page } = octave;
  const body = page.locator(".ideas-list");
  await openDiagnostics(octave);
  for (let part = 0; part < 4; part++) {
    await send(octave, Array.from({ length: 5 }, (_, index) => `Maybe support garden tool ${part * 5 + index + 1} later.`).join("\n"));
  }
  await openIdeas(octave);
  await button(octave, /suggestions$/).click();
  const items = suggestions(octave).getByRole("list", { name: "To review" }).getByRole("listitem");
  const count = await items.count();
  expect(count).toBeGreaterThan(9);
  await items.nth(1).getByText(/Where this was said/).click();
  await expect(items.nth(1).locator("blockquote")).toBeVisible();
  await body.evaluate((element) => element.scrollTo(0, 260));
  await octave.screenshot("ideas-suggestions-left");
  await closeIdeas(octave);
  await openIdeas(octave);
  await expect(button(octave, /suggestions$/)).toHaveAttribute("aria-pressed", "true");
  expect(await body.evaluate((element) => element.scrollTop)).toBe(260);
  await expect(items.nth(1).locator("details")).toHaveAttribute("open", "");
  await octave.screenshot("ideas-suggestions-returned");
  await octave.quit();
});

test("live and reflected suggestions explain the benefit and show evidence inline", async ({ lab }) => {
  const first = await lab.open("reflection");
  await openDiagnostics(first);
  const quote = "I want to run tasks on a VPS";
  await send(first, quote + " so I can close my laptop and sleep.");
  await first.app.close();
  const store = new Store(join(first.launch.profile.root, "data", "octave.db"));
  try {
    const ideas = new Ideas({ store, accept(work) { store.transaction(work); return { status: "accepted" }; },
      addDiscussion() { throw new Error(); }, isReadable: () => true, release() {} });
    const project = fixtureIds.octave;
    const proposal = { project, goal: "Run tasks on a VPS", benefit: "Keep builds running while the laptop is offline.", raisedBy: "You", quote };
    const live = ideaTool(store, ideas, [project], fixtureIds.diagnostics, () => true);
    const reflect = ideaTool(store, ideas, [project], null, () => true);
    expect(live.call(proposal).isError).toBe(false);
    expect(reflect.call(proposal).isError).toBe(false);
    expect(reflect.call({ ...proposal, goal: "Check the remote runner before launch",
      benefit: "Flag an unreachable server before a long build gets stuck.", raisedBy: "Octave" }).isError).toBe(false);
  } finally { store.close(); }
  const app = await lab.open("reflection");
  await app.page.setViewportSize({ width: 1047, height: 600 });
  await app.row("Octave", "Agent diagnostics").click();
  await openIdeas(app);
  await button(app, "2 suggestions").click();
  const row = suggestion(app, "Run tasks on a VPS");
  await expect(row).toContainText("Keep builds running");
  await expect(suggestion(app, "Check the remote runner before launch").locator("summary")).toContainText("Octave");
  await row.locator("summary").press("Enter");
  await expect(row.locator("blockquote")).toHaveCount(1);
  await expect(row.getByText("You · Reflection")).toBeVisible();
  await app.page.screenshot({path:"test-reports/screenshots/ideas-reflection.png", animations:"disabled", scale:"css"});
});
