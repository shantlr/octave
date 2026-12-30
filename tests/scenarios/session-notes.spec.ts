import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { delayNextComment } from "../support/comment-save.ts";
import { expect, test, type Instance } from "../support/lab.ts";

type Window = { octave: OctaveBridge };
const title = "Agent diagnostics";
const parts = ({ page }: Instance, session = title, project = "Octave") => {
  const row = page.getByRole("region", { name: project, exact: true }).locator(".session-row", { hasText: session });
  const editor = page.getByRole("dialog", { name: "Session note" });
  const button = (name: string) => editor.getByRole("button", { name, exact: true });
  return { row, editor, field: editor.getByRole("textbox"), preview: row.locator(".note-preview"), save: button("Save"), cancel: button("Cancel"), remove: button("Remove") };
};
async function openFromMenu(octave: Instance, item: string) {
  const { row, field } = parts(octave);
  await row.hover();
  await row.locator(".session-more").click();
  await row.getByRole("button", { name: item, exact: true }).click();
  await expect(field).toBeFocused();
}
test("title focus surrounds the note and every part of the row can reorder without clicking", async ({ lab }) => {
  const octave = await lab.open("order");
  const { page } = octave;
  const { row, field, save, preview, editor } = parts(octave);
  const discussion = row.locator(".discussion");
  const more = row.locator(".session-more");
  await openFromMenu(octave, "Add note");
  await field.fill("Check the preview");
  await save.click();
  await expect(preview).toBeVisible();
  await page.mouse.move(0, 0);
  await more.press("Shift+Tab");
  await expect(discussion).toBeFocused();
  await expect(row).toHaveCSS("outline-width", "2px");
  await expect(discussion).toHaveCSS("outline-style", "none");
  await octave.screenshot("discussion-focus");
  for (const control of [more, preview]) {
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
    await expect(row).toHaveCSS("outline-style", "none");
    await expect(control).toHaveCSS("outline-width", "2px");
  }
  await octave.screenshot("preview-focus");
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [index, control] of [preview, more, row, discussion].entries()) {
    await row.hover();
    const box = (await control.boundingBox())!;
    const x = box.x + (control === row ? 8 : box.width / 2);
    const y = box.y + (control === row ? box.height - 5 : box.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + (index % 2 ? -35 : 35), { steps: 6 });
    await expect(row).toHaveCSS("cursor", "grabbing");
    await page.mouse.up();
    await expect(row.locator("..").locator("xpath=preceding-sibling::li")).toHaveCount(index % 2 ? 0 : 1);
    await expect(editor).toHaveCount(0);
    await expect(row.locator(":popover-open")).toHaveCount(0);
    await expect(discussion).toHaveAttribute("aria-current", "false");
  }
  await preview.click();
  await expect(field).toBeFocused();
});

const conversation = ({ page }: Instance) => page.evaluate(async () => {
  const { entries, runs, drafts, decisions, briefs } = await (globalThis as unknown as Window).octave.getWorkspace();
  return { entries, runs, drafts, decisions, briefs };
});

test("a note stays on its session through a switch and a restart, and the conversation does not change", async ({ lab }) => {
  const octave = await lab.open("notes");
  const { page } = octave;
  const { editor, field, preview, save, cancel, remove } = parts(octave);
  const before = await conversation(octave);
  await expect(page.locator(".note-preview")).toHaveCount(0);
  await openFromMenu(octave, "Add note");
  await expect(save).toBeDisabled();
  await expect(remove).toHaveCount(0);
  await field.fill("   ");
  await expect(save).toBeDisabled();
  await octave.screenshot("note-empty");
  await field.fill("Test on a smaller screen before merging");
  await octave.screenshot("note-new");
  await save.click();
  await expect(editor).toHaveCount(0);
  await expect(preview).toHaveText("Test on a smaller screen before merging");
  await expect(page.locator(".note-preview")).toHaveCount(1);
  // The title reaches down to the note, and must not cover the top of its words.
  expect(await preview.evaluate((button) => {
    const { left, top } = button.getBoundingClientRect();
    return button.contains((globalThis as any).document.elementFromPoint(left + 10, top + 3));
  })).toBe(true);
  await octave.screenshot("note-saved");

  await octave.row("OES", "Passenger types").click();
  await expect(preview).toHaveText("Test on a smaller screen before merging");
  await octave.screenshot("note-other-session");
  // Reading or editing a note leaves the selected session alone.
  await preview.click();
  await expect(field).toHaveValue("Test on a smaller screen before merging");
  await expect(octave.row("OES", "Passenger types")).toHaveAttribute("aria-current", "true");
  await field.fill("Ask about the copy\nThen check the smaller screen, and whatever else needs a very long line");
  await field.press("ControlOrMeta+Enter");
  await expect(editor).toHaveCount(0);
  await expect(preview).toContainText("Ask about the copy");
  await expect(preview).toBeFocused();
  await preview.click();
  await field.fill("Given up");
  await cancel.click();
  await expect(preview).toContainText("Ask about the copy");
  expect(await page.locator(".projects").evaluate(list => list.scrollWidth - list.clientWidth)).toBe(0);
  expect(await conversation(octave)).toEqual(before);
  await octave.app.close();

  const again = await lab.open("notes");
  const restarted = parts(again);
  await expect(restarted.preview).toHaveText(/^Ask about the copy\s+Then check/);
  await expect(again.page.locator(".note-preview")).toHaveCount(1);
  const reopened = await conversation(again);
  await restarted.preview.click();
  await again.screenshot("note-after-restart");
  await restarted.remove.click();
  await expect(restarted.preview).toHaveCount(0);
  await expect(restarted.row.locator(".discussion")).toBeFocused();
  expect(await conversation(again)).toEqual(reopened);
  await again.quit();
});

test("a right click opens the note, also of a linked session, and every other way to close keeps the text", async ({ lab }) => {
  const octave = await lab.open("note-dismiss");
  const { page } = octave;
  const linked = parts(octave, "Passenger types", "Octave");
  const home = parts(octave, "Passenger types", "OES");
  await linked.row.click({ button: "right" });
  await expect(linked.field).toBeFocused();
  // Still open after the button is up.
  await page.waitForTimeout(100);
  await expect(linked.editor).toBeVisible();
  // It slides in, and its place counts only after that.
  await expect.poll(() => linked.editor.evaluate((element) => element.getAnimations().length)).toBe(0);
  const [box, place] = [await linked.row.boundingBox(), await linked.editor.boundingBox()];
  expect(place!.x).toBeCloseTo(box!.x + box!.width + 8, 0);
  expect(place!.y).toBeCloseTo(box!.y, 0);
  await linked.field.fill("Half a thought");
  await page.mouse.click(900, 500);
  await expect(linked.editor).toHaveCount(0);
  await expect(home.preview).toHaveText("UnsavedHalf a thought");
  await octave.screenshot("note-unsaved");
  await linked.preview.click();
  await expect(linked.field).toHaveValue("Half a thought");
  await page.keyboard.press("Escape");
  await expect(linked.editor).toHaveCount(0);
  await expect(linked.preview).toContainText("Half a thought");
  await linked.preview.click();
  await linked.cancel.click();
  await expect(page.locator(".note-preview")).toHaveCount(0);
  await octave.quit();
});

for (const dismissed of [false, true]) {
  test(`a failed save keeps the note ${dismissed ? "after its editor has closed" : "in the open editor"}`, async ({ lab }) => {
    const octave = await lab.open("note-failure");
    const { page } = octave;
    const { editor, field, preview, save } = parts(octave);
    const fail = await delayNextComment(octave, "discussion.note");
    await openFromMenu(octave, "Add note");
    await field.fill("Do not lose this");
    await save.click();
    if (dismissed) {
      await page.mouse.click(900, 500);
      await expect(editor).toHaveCount(0);
      await fail();
      await expect(preview).toHaveText("UnsavedDo not lose this");
      await preview.click();
    } else {
      await fail();
      await expect(editor.getByRole("alert")).toHaveText("Could not save the note. Try again.");
      await octave.screenshot("note-failed");
    }
    await expect(field).toHaveValue("Do not lose this");
    await save.click();
    await expect(editor).toHaveCount(0);
    await expect(preview).toHaveText("Do not lose this");
    const saved = await page.evaluate(async id => (await (globalThis as unknown as Window).octave.getWorkspace()).discussions.find(item => item.id === id)?.note, fixtureIds.diagnostics);
    expect(saved).toBe("Do not lose this");
    await octave.quit();
  });
}

test("the editor fades in, and not with reduced motion", async ({ lab }) => {
  const octave = await lab.open("note-motion");
  const { page } = octave;
  const { editor, cancel } = parts(octave);
  await openFromMenu(octave, "Add note");
  await expect(editor).toHaveCSS("animation-name", "note-editor-appear");
  await cancel.click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openFromMenu(octave, "Add note");
  await expect(editor).toHaveCSS("animation-name", "none");
  await octave.quit();
});
