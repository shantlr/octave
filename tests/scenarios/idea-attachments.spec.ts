import { chmodSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Locator } from "@playwright/test";
import { splitAttachments, type OctaveBridge } from "@octave/contracts";
import { expect, test, type Instance } from "../support/lab.ts";

type Window = { octave: OctaveBridge };
const workspace = (octave: Instance) => octave.page.evaluate(() => (globalThis as unknown as Window).octave.getWorkspace());
const button = (within: Instance["page"] | Locator, name: string | RegExp) => within.getByRole("button", { name, exact: true });
const shot = (octave: Instance, name: string) => octave.page.screenshot({ path: `test-reports/screenshots/idea-attachments-${name}.png`, animations: "disabled" });
const attachments = (octave: Instance) => join(octave.launch.profile.root, "data", "attachments");
const stored = (octave: Instance) => (existsSync(attachments(octave)) ? readdirSync(attachments(octave)) : []);
const quick = (octave: Instance) => octave.page.getByRole("dialog", { name: "New idea" });
const ideas = (octave: Instance) => octave.page.getByRole("dialog", { name: "Ideas", exact: true });
const rows = (octave: Instance) => ideas(octave).locator(".idea-row");
const note = (octave: Instance) => ideas(octave).getByRole("textbox", { name: "Note", exact: true });
const saved = (octave: Instance) => expect(ideas(octave).getByRole("region", { name: "Note", exact: true }).getByRole("status")).toHaveText("Saved");
const preview = (octave: Instance) => octave.page.getByRole("dialog", { name: "File preview" });
const chips = (within: Locator) => within.getByRole("group", { name: "Attachments" }).locator(".idea-file");

const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="220"><rect width="360" height="220" fill="#ddd8f6"/><rect x="28" y="24" width="304" height="180" rx="14" fill="white"/><rect x="46" y="43" width="268" height="38" rx="9" stroke="#7257db" stroke-width="3" fill="white"/><text x="62" y="68" font-family="Arial" font-size="17">Search ideas</text><path stroke="#dbdbe6" stroke-width="12" d="M50 110h185M50 142h245M50 174h130"/></svg>`;

/** One page with a title, and the smallest structure that a viewer accepts. */
function pdf(title: string) {
  const content = `BT /F1 24 Tf 40 220 Td (${title}) Tj ET`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>", `<</Length ${content.length}>>stream\n${content}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let text = "%PDF-1.4\n";
  const places = objects.map((object, index) => {
    const place = text.length;
    text += `${index + 1} 0 obj${object}endobj\n`;
    return place;
  });
  const start = text.length;
  text += `xref\n0 6\n0000000000 65535 f \n${places.map((place) => `${String(place).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(text);
}

const notesPdf = { name: "Notes.pdf", mimeType: "application/pdf", buffer: pdf("Search in Ideas") };
const textFile = (name: string, text = name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });

/** A real picture, drawn in the window, arrives like one from the clipboard or from a folder. */
const give = (target: Locator, how: "paste" | "drop", name: string) =>
  target.evaluate(async (element: any, [how, name, drawing]) => {
    const view = element.ownerDocument.defaultView;
    const image = new view.Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(drawing!)}`;
    await image.decode();
    const canvas = Object.assign(element.ownerDocument.createElement("canvas"), { width: 360, height: 220 });
    canvas.getContext("2d").drawImage(image, 0, 0);
    const blob = await new Promise<any>((resolve) => canvas.toBlob(resolve));
    const data = new view.DataTransfer();
    data.items.add(new view.File([blob], name, { type: "image/png" }));
    const options = { bubbles: true, cancelable: true };
    element.dispatchEvent(how === "paste" ? new view.ClipboardEvent("paste", { ...options, clipboardData: data }) : new view.DragEvent("drop", { ...options, dataTransfer: data }));
  }, [how, name, drawing] as const);

const choose = (within: Locator, files: { name: string; mimeType: string; buffer: Buffer }[]) => within.locator('input[type="file"]').setInputFiles(files);

/** Commands of this type wait, fail or work again. Everything else reaches the core. */
const control = (octave: Instance, type: string, mode: "wait" | "fail" | "work") =>
  octave.app.evaluate(({ ipcMain }, [type, mode]) => {
    const shared = globalThis as unknown as { modes?: Record<string, string>; waiting?: (() => void)[] };
    if (!shared.modes) {
      shared.modes = {};
      shared.waiting = [];
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", async (event, input) => {
        const now = shared.modes![input.type];
        if (now === "fail") throw new Error("Failed");
        if (now === "wait") await new Promise<void>((resolve) => shared.waiting!.push(resolve));
        return original(event, input);
      });
    }
    shared.modes[type!] = mode!;
    if (mode === "work") for (const go of shared.waiting!.splice(0)) go();
  }, [type, mode] as const);

async function openIdeas(octave: Instance) {
  await expect(octave.page.locator("dialog")).toHaveCount(0);
  const project = await octave.page.locator(".conversation > header .home").textContent();
  await button(octave.page, `${project} ideas`).click();
  await expect(ideas(octave)).toHaveCSS("opacity", "1");
}
async function close(octave: Instance) {
  await octave.page.keyboard.press("Escape");
  await expect(octave.page.locator("dialog")).toHaveCount(0);
}
async function begin(octave: Instance) {
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1280, 800));
  await octave.row("Octave", "Agent diagnostics").click();
  await expect(octave.message).toBeVisible();
}

test("an idea with only files is captured, previewed, reopened and cleaned up", async ({ lab }) => {
  const octave = await lab.open("idea-files");
  const { page } = octave;
  await begin(octave);
  const modal = quick(octave);
  const field = modal.getByRole("textbox");

  await test.step("a screenshot and a file join the draft, and text still pastes as text", async () => {
    await page.keyboard.press("ControlOrMeta+i");
    await expect(field).toBeFocused();
    await field.evaluate((element: any) => {
      const view = element.ownerDocument.defaultView;
      const data = new view.DataTransfer();
      data.setData("text/plain", "words");
      // A page cannot paste by itself. Octave only must not stop it.
      const event = new view.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
      element.dispatchEvent(event);
      if (event.defaultPrevented) throw new Error("Text was stopped");
    });
    await give(field, "paste", "Search.png");
    await expect(chips(modal)).toHaveCount(1);
    await choose(modal, [notesPdf]);
    await expect(chips(modal)).toHaveText(["Search.png", "PDFNotes.pdf"]);
    await expect(field).toHaveValue("");
    await expect(field).toBeFocused();
    await expect(chips(modal).first().locator("img")).toBeVisible();
    expect((await chips(modal).first().boundingBox())!.height).toBeLessThanOrEqual(36);
    await field.fill("Keep the search field visible when scrolling through saved ideas.");
    await expect(modal).toHaveCSS("opacity", "1");
    await shot(octave, "capture");
    await modal.screenshot({ path: "test-reports/screenshots/idea-attachments-capture-modal.png", animations: "disabled" });
  });

  await test.step("a thumbnail and a name open the preview, and the draft stays", async () => {
    await button(modal, "Preview Search.png").locator("img").click();
    await expect(preview(octave).getByRole("img", { name: "Search.png" })).toBeVisible();
    await expect(preview(octave)).toHaveCSS("opacity", "1");
    await shot(octave, "preview-image");
    // It would save the idea behind the preview.
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(modal).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview(octave)).toHaveCount(0);
    await expect(modal).toBeVisible();
    await expect(field).toHaveValue("Keep the search field visible when scrolling through saved ideas.");
    await expect(button(modal, "Preview Search.png")).toBeFocused();

    await button(modal, "Preview Notes.pdf").getByText("Notes.pdf").click();
    await expect(preview(octave).locator("iframe")).toBeVisible();
    await expect.poll(() => page.frames().some((frame) => frame.url().startsWith("chrome-extension://"))).toBe(true);
    await page.waitForTimeout(1000);
    await shot(octave, "preview-pdf");
    // The viewer has the keyboard now, and Escape still closes the preview only.
    const box = (await preview(octave).locator("iframe").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => page.evaluate(() => (globalThis as any).document.activeElement.tagName)).toBe("IFRAME");
    // A key of the test goes to the page around the viewer. One of the window takes the way of the keyboard.
    await octave.app.evaluate(({ BrowserWindow }) => {
      const { webContents } = BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!;
      for (const type of ["keyDown", "keyUp"] as const) webContents.sendInputEvent({ type, keyCode: "Escape" });
    });
    await expect(preview(octave)).toHaveCount(0);
    await expect(modal).toBeVisible();
    await button(modal, "Preview Notes.pdf").click();
    await button(preview(octave).locator("header"), "Close").click();
    await expect(chips(modal)).toHaveCount(2);
  });

  await test.step("a file that is too large is named, and the rest of the draft stays", async () => {
    // Too much for the connection of the test, so the window makes it.
    await field.evaluate((element: any) => {
      const view = element.ownerDocument.defaultView;
      const data = new view.DataTransfer();
      data.items.add(new view.File([new Uint8Array(25 * 1024 * 1024 + 1)], "Recording.mov"));
      element.dispatchEvent(new view.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    });
    await expect(modal.getByRole("alert")).toHaveText("“Recording.mov” exceeds 25 MB. Choose a smaller file.");
    await expect(chips(modal)).toHaveCount(2);
    await expect(field).toHaveValue(/^Keep the search/);
    await shot(octave, "too-large");
    expect(stored(octave)).toHaveLength(2);
  });

  await test.step("the draft comes back with its files, and saves without text", async () => {
    await field.fill("");
    await close(octave);
    await page.keyboard.press("ControlOrMeta+i");
    await expect(chips(modal)).toHaveCount(2);
    await expect(button(modal, "Save idea")).toBeEnabled();
    await button(modal, "Save idea").click();
    await expect(page.locator("dialog")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+i");
    await expect(chips(modal)).toHaveCount(0);
    await close(octave);
  });
  await octave.quit();

  const again = await lab.open("idea-files");
  await begin(again);
  await openIdeas(again);
  await test.step("after a restart it has its name and both files", async () => {
    await expect(rows(again)).toHaveText([/Search\.png2 attached/]);
    await rows(again).getByRole("button").click();
    await expect(chips(ideas(again))).toHaveText(["Search.png", "PDFNotes.pdf"]);
    await button(ideas(again), "Preview Search.png").click();
    await expect(preview(again).getByRole("img", { name: "Search.png" })).toBeVisible();
    await again.page.keyboard.press("Escape");
    await expect(preview(again)).toHaveCount(0);
    await ideas(again).getByRole("searchbox").fill("notes.pdf");
    await expect(rows(again)).toHaveCount(1);
    await ideas(again).getByRole("searchbox").fill("");
    await note(again).fill("Keep the search field visible when scrolling through saved ideas.");
    await saved(again);
    await again.page.mouse.move(0, 0);
    await shot(again, "editor");
    await ideas(again).screenshot({ path: "test-reports/screenshots/idea-attachments-editor-modal.png", animations: "disabled" });
    const size = (width: number, height: number) => again.app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(width!, height!), [width, height]);
    await size(760, 480);
    await shot(again, "editor-small");
    await expect(button(ideas(again), "Start discussion")).toBeInViewport();
    await size(1280, 800);
    await note(again).fill("");
    await saved(again);
  });

  await test.step("a removal that is not saved keeps the file", async () => {
    await control(again, "idea.save", "fail");
    await button(ideas(again), "Remove Notes.pdf").click();
    await expect(ideas(again).getByRole("alert")).toContainText("Not saved.");
    expect(stored(again)).toHaveLength(2);
    await control(again, "idea.save", "work");
    await button(ideas(again), "Try again").click();
    await saved(again);
    await expect(preview(again)).toHaveCount(0);
    await expect.poll(() => stored(again).length).toBe(1);
  });

  await test.step("a deleted idea keeps its file for Undo, and loses it when Ideas closes", async () => {
    await button(ideas(again), "Delete").click();
    await expect(rows(again)).toHaveCount(0);
    await expect(ideas(again).getByText("Deleted “Search.png”")).toBeVisible();
    await shot(again, "deleted");
    expect(stored(again)).toHaveLength(1);
    await button(ideas(again), "Undo").click();
    await expect(chips(ideas(again)).locator("img")).toBeVisible();
    await button(ideas(again), "Preview Search.png").click();
    await expect(preview(again).getByRole("img", { name: "Search.png" })).toBeVisible();
    await again.page.keyboard.press("Escape");
    await expect(preview(again)).toHaveCount(0);
    await button(ideas(again), "Delete").click();
    await expect(rows(again)).toHaveCount(0);
    await close(again);
    await expect.poll(() => stored(again)).toEqual([]);
  });
  await again.quit();
});

test("a discussion gets the files of its ideas and keeps them", async ({ lab }) => {
  const octave = await lab.open("idea-start");
  const { page } = octave;
  await begin(octave);
  await openIdeas(octave);
  const write = async (text: string, file: { name: string; mimeType: string; buffer: Buffer }) => {
    await button(ideas(octave), "New idea").click();
    await expect(note(octave)).toHaveValue("");
    await expect(chips(ideas(octave))).toHaveCount(0);
    if (text) await note(octave).fill(text);
    await choose(ideas(octave), [file]);
    await expect(chips(ideas(octave))).toHaveCount(1);
    await saved(octave);
  };
  await write("Group checks by result", textFile("checks.txt", "All checks"));
  await write("", textFile("fares.csv", "Day,Fare"));
  await test.step("a text file shows its words", async () => {
    await button(ideas(octave), "Preview fares.csv").click();
    await expect(preview(octave).locator("pre")).toHaveText("Day,Fare");
    await expect(preview(octave)).toHaveCSS("opacity", "1");
    await shot(octave, "preview-text");
    await page.keyboard.press("Escape");
    await expect(preview(octave)).toHaveCount(0);
  });
  const discussions = async () => (await workspace(octave)).discussions.length;
  const before = await discussions();
  for (const name of ["Select Group checks by result", "Select fares.csv"]) await page.getByRole("checkbox", { name }).check();

  await test.step("a file that is gone is named, and nothing starts", async () => {
    const { notes } = (await workspace(octave)).ideas;
    const fares = notes.flatMap(({ text }) => splitAttachments(text).files).find(({ name }) => name === "fares.csv")!;
    const path = join(attachments(octave), fares.id, fares.name);
    chmodSync(path, 0o000);
    await button(ideas(octave), "Discuss selected").click();
    await expect(ideas(octave).getByRole("alert")).toHaveText("“fares.csv” could not be read, so no discussion was started. Your ideas are unchanged. Remove it or attach it again.");
    await shot(octave, "missing-file");
    expect(await discussions()).toBe(before);
    await expect(rows(octave)).toHaveCount(2);
    chmodSync(path, 0o600);
  });

  await test.step("trying again starts one unsent discussion with every file", async () => {
    await octave.controlAgent({ type: "set-available", backendId: "sample", isAvailable: false });
    await button(ideas(octave), "Discuss selected").click();
    await expect(octave.message).toHaveValue("fares.csv\n\n---\n\nGroup checks by result\n\nAttached: checks.txt\n\n---\n\nHelp me explore these ideas together.");
    await expect(page.locator(".composer .attachment-list .files button")).toHaveText(["fares.csv", "checks.txt"]);
    expect(await discussions()).toBe(before + 1);
    await shot(octave, "draft");
  });

  await test.step("the ideas can go, and the draft still has its files", async () => {
    await openIdeas(octave);
    for (const left of [1, 0]) {
      await rows(octave).first().locator(".idea-select").click();
      await button(ideas(octave), "Delete").click();
      await expect(rows(octave)).toHaveCount(left);
    }
    await close(octave);
    expect(stored(octave)).toHaveLength(2);
    await octave.controlAgent({ type: "set-available", backendId: "sample", isAvailable: true });
    await octave.message.press("ControlOrMeta+Enter");
    await expect(page.locator(".bubble .attachment-list")).toContainText("checks.txt");
    await octave.finishLatest(4);
  });
  await octave.quit();

  const again = await lab.open("idea-start");
  const files = (await workspace(again)).ideas.notes;
  expect(files).toEqual([]);
  // The start has looked for files that nothing needs, after the window was there.
  await again.page.waitForTimeout(1500);
  const contents = stored(again).map((id) => readdirSync(join(attachments(again), id)).filter((name) => name !== ".gitignore").map((name) => readFileSync(join(attachments(again), id, name), "utf8"))).flat();
  expect(contents.sort()).toEqual(["All checks", "Day,Fare"]);
  await again.quit();
});

test("files go to the idea they were given to, and a start waits for them", async ({ lab }) => {
  const octave = await lab.open("idea-slow");
  const { page } = octave;
  await begin(octave);
  await openIdeas(octave);
  for (const text of ["First idea", "Second idea"]) {
    await button(ideas(octave), "New idea").click();
    await note(octave).fill(text);
    await saved(octave);
  }
  await test.step("another idea is open by the time the file is stored", async () => {
    await control(octave, "attachment.save", "wait");
    await choose(ideas(octave), [textFile("second.txt")]);
    await expect(button(ideas(octave), "Delete")).toBeDisabled();
    await rows(octave).filter({ hasText: "First idea" }).locator(".idea-select").click();
    await expect(note(octave)).toHaveValue("First idea");
    await expect(button(ideas(octave), "Delete")).toBeEnabled();
    await control(octave, "attachment.save", "work");
    await expect(rows(octave).filter({ hasText: "Second idea" })).toContainText("1 attached");
    await expect(chips(ideas(octave))).toHaveCount(0);
    await expect(rows(octave).filter({ hasText: "First idea" })).not.toContainText("attached");
  });
  await test.step("the draft of another project does not get it either", async () => {
    await close(octave);
    await page.keyboard.press("ControlOrMeta+i");
    const modal = quick(octave);
    await control(octave, "attachment.save", "wait");
    await choose(modal, [textFile("octave.txt")]);
    await expect(button(modal, "Save idea")).toBeDisabled();
    await modal.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "OES", exact: true }).click();
    await control(octave, "attachment.save", "work");
    await expect.poll(() => stored(octave).length).toBe(2);
    await expect(chips(modal)).toHaveCount(0);
    await modal.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "Octave", exact: true }).click();
    await expect(chips(modal)).toHaveText(["TXToctave.txt"]);
    await button(modal, "Remove octave.txt").click();
    await expect(chips(modal)).toHaveCount(0);
    await expect(preview(octave)).toHaveCount(0);
    await expect.poll(() => stored(octave).length).toBe(1);
    await close(octave);
  });
  await test.step("a discussion that starts meanwhile has the file", async () => {
    await openIdeas(octave);
    await rows(octave).filter({ hasText: "First idea" }).locator(".idea-select").click();
    await control(octave, "attachment.save", "wait");
    await choose(ideas(octave), [textFile("late.txt")]);
    await button(ideas(octave), "Start discussion").click();
    await control(octave, "attachment.save", "work");
    await expect(page.locator(".bubble .attachment-list")).toContainText("late.txt");
    await octave.finishLatest(4);
    await button(page, "Linked idea").click();
    const pane = page.getByRole("complementary", { name: "Linked ideas" });
    await expect(chips(pane)).toHaveText(["TXTlate.txt"]);
    await expect(pane.getByRole("textbox")).toHaveValue("First idea");
    await shot(octave, "linked-pane");
    await button(pane, "Close linked ideas").click();
  });
  await test.step("a file that cannot be stored is named, and nothing is left of it", async () => {
    await openIdeas(octave);
    await rows(octave).filter({ hasText: "Second idea" }).locator(".idea-select").click();
    await control(octave, "attachment.save", "fail");
    await choose(ideas(octave), [textFile("lost.txt")]);
    await expect(ideas(octave).getByRole("alert")).toHaveText("“lost.txt” could not be attached. Try again.");
    await expect(chips(ideas(octave))).toHaveText(["TXTsecond.txt"]);
    await control(octave, "attachment.save", "work");
    expect(stored(octave)).toHaveLength(2);
  });
  await octave.quit();
});

test("a cleanup that was cut off goes on after a restart", async ({ lab }) => {
  const octave = await lab.open("idea-recovery");
  await begin(octave);
  await openIdeas(octave);
  await button(ideas(octave), "New idea").click();
  await choose(ideas(octave), [textFile("kept.txt"), textFile("gone.txt")]);
  await expect(chips(ideas(octave))).toHaveCount(2);
  await saved(octave);
  const { files } = splitAttachments((await workspace(octave)).ideas.notes[0]!.text);
  const folder = join(attachments(octave), files[1]!.id);
  chmodSync(folder, 0o500);
  await button(ideas(octave), "Remove gone.txt").click();
  await saved(octave);
  await expect.poll(async () => (await octave.diagnostics()).some(({ name }: any) => name === "attachments.cleanup-failed")).toBe(true);
  expect(stored(octave)).toHaveLength(2);
  await octave.quit();
  chmodSync(folder, 0o700);
  // And only a part of it is left.
  rmSync(join(folder, "gone.txt"));
  const again = await lab.open("idea-recovery");
  await expect.poll(() => stored(again)).toEqual([files[0]!.id]);
  await again.quit();
});
