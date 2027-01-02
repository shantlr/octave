import { readFileSync } from "node:fs";
import { join } from "node:path";
import { channels, emptyBrief, maxAttachmentBytes, sidebarWidths, splitAttachments, type OctaveBridge } from "@octave/contracts";
import { terminalChannels } from "@octave/contracts/terminal";
import { fixtureIds } from "@octave/core/scenarios";
import { checkoutRun, expect, test, type Instance, type Lab } from "../support/lab.ts";
import { openHandoff } from "../support/handoff.ts";
import type { Locator } from "@playwright/test";
import { delayNextComment } from "../support/comment-save.ts";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { choose, chooseModel, field, modelPicker } from "../support/select.ts";
import { updateCheckout } from "../support/update-demo.ts";
import { expectNear } from "../support/near.ts";

const shortReply = 4;

test("restores the selected session and thread across reload and restart", async ({ lab }) => {
  const octave = await lab.open("restore-thread");
  await octave.openRow("Octave", "Agent diagnostics");
  await octave.page.evaluate(async ([projectId, mainId]) => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    await octave.createDiscussion(crypto.randomUUID(), projectId, "Sizes", { mainId, question: "Which size?" });
  }, [fixtureIds.octave, fixtureIds.diagnostics] as const);
  const tab = (instance: Instance, name: string) => instance.page.locator(".focus-tabs").getByRole("button", { name });
  const check = async (instance: Instance, name: string) => {
    await expect(instance.row("Octave", "Agent diagnostics")).toHaveAttribute("aria-current", "true");
    await expect(tab(instance, name)).toHaveAttribute("aria-pressed", "true");
  };
  await tab(octave, "Sizes").click();
  await octave.page.reload();
  await check(octave, "Sizes");
  await octave.quit();
  const again = await lab.open("restore-thread");
  await check(again, "Sizes");
  await again.page.screenshot({ path: "test-reports/screenshots/restored-thread.png", animations: "disabled" });
  await tab(again, "Main").click();
  await again.quit();
  const main = await lab.open("restore-thread");
  await check(main, "Main");
  await main.page.screenshot({ path: "test-reports/screenshots/restored-main.png", animations: "disabled" });
});

const menu = (octave: Instance, name: string, item: string) => async () => {
  const button = octave.page.getByRole("button", { name, exact: true });
  await button.hover();
  await button.click();
  await octave.page.getByRole("button", { name: item, exact: true }).click();
};
const rows = (octave: Instance, project: string) => octave.page.getByRole("region", { name: project, exact: true }).locator(".discussion .title");

/** A label finds the fields of a dialog that still fades out as well, so this waits for its end. */
const onlyDialog = async ({ page }: Instance, name: string) => {
  await expect(page.locator(`dialog[open][aria-label="${name}"]`)).toBeVisible();
  await expect(page.locator("dialog")).toHaveCount(1);
};

test("from an empty profile to a closed and reopened discussion", async ({ lab }) => {
  const octave = await lab.open("empty", { scenario: "empty" });
  const { page } = octave;
  await octave.screenshot("01-empty");
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.getByRole("heading", { name: "New project" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Project name" })).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Create your first project" }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Octave");
  await octave.screenshot("02-new-project");
  await page.keyboard.press("Enter");

  await test.step("the empty discussion is ready to write in, and asks for a model", async () => {
    await expect(octave.message).toBeFocused();
    await octave.message.fill("How should the sidebar show projects without open work?");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await expect(page.getByText("Choose a model to send")).toBeVisible();
    await octave.screenshot("03-choose-agent");
  });

  await test.step("a global default applies here", async () => {
    await page.keyboard.press("ControlOrMeta+,");
    await onlyDialog(octave, "Settings");
    const agents = page.getByRole("dialog", { name: "Settings" });
    await expect(field(agents, "Default model")).toHaveText("Ask each time");
    await expect(field(agents, "Thinking level")).toHaveCount(0);
    await chooseModel(agents, "Default model", "Detailed");
    await choose(agents, "Thinking level", "High");
    await octave.screenshot("04-settings-agents");
    const settings = page.getByRole("navigation", { name: "Settings" });
    await settings.getByRole("button", { name: "Storage" }).click();
    await expect(field(page, "Compress closed discussions")).toHaveText("After 24 hours");
    await expect(field(page, "Delete merged branches")).toHaveText("After 7 days");
    await expect(page.getByRole("dialog", { name: "Settings" }).getByLabel("Usage")).toContainText("Merged branches ready to delete0");
    // There is nothing to clean up yet.
    await expect(page.getByRole("button", { name: "Clean up now" })).toBeDisabled();
    await octave.screenshot("storage");
    await settings.getByRole("button", { name: "Agents" }).click();
    // The agent of the default has the same level. One without levels clears it, and the first one does not get it back.
    await chooseModel(agents, "Default model", "Sample agent default");
    await expect(field(agents, "Thinking level")).toHaveText("High");
    await chooseModel(agents, "Default model", "Sample without options");
    await expect(field(agents, "Thinking level")).toHaveCount(0);
    await chooseModel(agents, "Default model", "Sample agent default");
    await expect(field(agents, "Thinking level")).toHaveText("Default (Low)");
    await page.keyboard.press("Escape");
    await expect(field(page, "Model for this discussion")).toHaveText("Detailed");
  });

  await test.step("the first message names the discussion", async () => {
    await octave.message.press("ControlOrMeta+Enter");
    await expect(rows(octave, "Octave")).toHaveText("How should the sidebar show projects without open work?");
    await octave.finishLatest(shortReply);
    await expect(octave.reply).toContainText("nothing left this computer");
    await octave.screenshot("05-first-reply");
  });

  await test.step("the project overrides the default and goes back to it", async () => {
    // Settings has a field of the same name, also while it fades out.
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
    await menu(octave, "Octave menu", "Project settings")();
    await expect(page.getByRole("form", { name: "Project settings" })).toBeVisible();
    await expect(field(page, "Default model")).toHaveText("DetailedGlobal");
    await chooseModel(page, "Default model", "Sample without options");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await octave.screenshot("06-project-settings");
    await rows(octave, "Octave").first().click();
    await expect(field(page, "Model for this discussion")).toHaveText("Sample without options");
    await menu(octave, "Octave menu", "Project settings")();
    await expect(page.getByRole("form", { name: "Project settings" })).toBeVisible();
    await chooseModel(page, "Default model", "Global default · Detailed");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await rows(octave, "Octave").first().click();
    await expect(field(page, "Model for this discussion")).toHaveText("Detailed");
  });

  await test.step("rename, close, find it in the history and reopen it", async () => {
    await menu(octave, "Discussion menu", "Rename")();
    await page.getByRole("textbox", { name: "Discussion name" }).fill("Quiet sidebar");
    await page.keyboard.press("Enter");
    await expect(rows(octave, "Octave")).toHaveText("Quiet sidebar");
    await octave.message.fill("Kept while closed");
    await menu(octave, "Discussion menu", "Close discussion")();
    await expect(page.getByRole("heading", { name: "No open discussions" })).toBeVisible();
    await page.getByRole("button", { name: "Octave", exact: true }).click();
    await expect(page.getByLabel("Project name")).toHaveValue("Octave");
    await page.getByRole("button", { name: "History" }).click();
    await expect(page.getByRole("region", { name: "History", exact: true }).getByRole("button", { name: "Quiet sidebar" })).toBeVisible();
    await octave.screenshot("07-nothing-open");
  });
  await octave.quit();

  const again = await lab.open("empty", { scenario: "empty" });
  await again.page.getByRole("button", { name: "Show projects" }).click();
  await again.page.getByRole("button", { name: "Octave Nothing open" }).click();
  await expect(again.page.getByRole("dialog")).toHaveCount(0);
  await expect(again.page.getByLabel("Project name")).toHaveValue("Octave");
  await again.page.getByRole("button", { name: "History" }).click();
  await again.screenshot("08-history");
  await again.page.getByRole("region", { name: "History", exact: true }).getByRole("button", { name: "Quiet sidebar" }).click();
  await again.page.getByRole("button", { name: "Reopen Quiet sidebar" }).click();
  await expect(again.reply).toContainText("nothing left this computer");
  await expect(again.message).toHaveValue("Kept while closed");
  expect(await again.controlAgent({ type: "stats" })).toMatchObject({ connections: 0 });
  await again.quit();
});

test("a discussion linked to another project stays one discussion", async ({ lab }) => {
  const octave = await lab.open("links");
  const { page } = octave;
  await page.getByRole("button", { name: "New project" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("textbox", { name: "Project name" }).fill("Reginald");
  await page.keyboard.press("Enter");
  await octave.row("OES", "Passenger types").click();
  await menu(octave, "Discussion menu", "Show in other projects…")();
  await page.getByRole("checkbox", { name: "Reginald" }).check();
  const research = page.getByRole("group", { name: "Reginald", exact: true }).getByRole("checkbox", { name: "Allow repository research" });
  await expect(research).not.toBeChecked();
  await research.check();
  await octave.screenshot("09-links");
  await page.keyboard.press("ControlOrMeta+Enter");
  await octave.deliver(6);
  await expect(rows(octave, "Reginald")).toHaveText(["New discussion", "Passenger types"]);
  await expect(rows(octave, "Octave")).toHaveText(["Agent diagnostics", "Passenger types"]);
  await expect(octave.row("OES", "Passenger types")).toContainText("Question");
  await expect(page.getByRole("region", { name: "Permission request" })).toHaveCount(1);
  await octave.screenshot("10-shared-request");
  const permission = page.getByRole("region", { name: "OES", exact: true }).getByRole("button", { name: "Permission", exact: true });
  await permission.focus();
  const panel = page.getByRole("dialog", { name: "Permission requested" });
  await expect(panel).toBeVisible();
  await octave.screenshot("sidebar-permission");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await menu(octave, "Discussion menu", "Show in other projects…")();
  await onlyDialog(octave, "Show in other projects");
  await expect(research).toBeChecked();
  await page.keyboard.press("Escape");
  // Work in progress has to be stopped before its discussion can be closed.
  await page.getByRole("button", { name: "Discussion menu" }).click();
  await expect(page.getByRole("button", { name: "Close discussion" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("Stopped. What arrived until then is kept.")).toBeVisible();
  await expect(octave.row("OES", "Passenger types")).not.toContainText("Question");
  await octave.quit();
});

test("a change of settings leaves the running reply alone, and a missing agent is never replaced", async ({ lab }) => {
  const octave = await lab.open("choice");
  const { page } = octave;
  const agent = field(page, "Model for this discussion");
  await octave.deliver();
  await octave.message.fill("Next question");
  await agent.click();
  await expect(modelPicker(page, "Model for this discussion")).toContainText("Applies from the next reply. Until then, your messages go to Sample agent.");
  await octave.screenshot("11-agent-choice");
  await modelPicker(page, "Model for this discussion").getByRole("button", { name: "Sample without options", exact: true }).click();
  await expect(agent).toHaveText("Sample without options");
  await expect(page.getByTestId("reply").locator("small")).toHaveText("Sample agent");
  await page.getByRole("button", { name: "Stop", exact: true }).click();

  await octave.controlAgent({ type: "set-available", backendId: "sample-plain", isAvailable: false });
  await expect(page.getByRole("status").filter({ hasText: "Not available right now" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await expect(agent).toHaveText("Sample without options");
  await octave.screenshot("12-agent-gone");
  await octave.controlAgent({ type: "set-available", backendId: "sample-plain", isAvailable: true });
  await octave.message.press("ControlOrMeta+Enter");
  await octave.finishLatest(shortReply);
  await expect(page.getByTestId("reply").locator("small")).toHaveText(["Sample agent", "Sample without options"]);
  await octave.quit();
});

test("a list of options works with the keyboard alone and says what it does", async ({ lab }) => {
  const octave = await lab.open("select");
  const { page } = octave;
  const { keyboard } = page;
  const wait = field(page, "Compress closed discussions");
  const branches = field(page, "Delete merged branches");
  const list = page.getByRole("listbox");
  /** What a screen reader announces: the option that the focused field points to. */
  const active = async () => page.locator(`[id="${await wait.getAttribute("aria-activedescendant")}"]`).textContent();
  const press = async (...keys: string[]) => {
    for (const key of keys) await keyboard.press(key);
  };
  await press("ControlOrMeta+,");
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Storage" }).click();
  await wait.focus();

  await test.step("each way to open it starts at the current choice", async () => {
    for (const key of ["Enter", "Space", "ArrowDown", "ArrowUp"]) {
      await press(key);
      await expect(list).toBeVisible();
      await expect(wait).toHaveAttribute("aria-expanded", "true");
      expect(await active()).toBe("After 24 hours");
      await expect(list.getByRole("option", { selected: true })).toHaveText("After 24 hours");
      await press("Escape");
      await expect(list).toHaveCount(0);
      await expect(wait).toHaveAttribute("aria-expanded", "false");
      await expect(wait).toBeFocused();
    }
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  });

  await test.step("moving chooses nothing", async () => {
    await press("Home");
    expect(await active()).toBe("After 24 hours");
    await press("ArrowUp");
    expect(await active()).toBe("After 24 hours");
    await press("PageDown", "ArrowDown");
    expect(await active()).toBe("Never");
    await expect(list.getByRole("option")).toHaveText(["After 24 hours", "After 7 days", "After 30 days", "Never"]);
    await octave.screenshot("20-select-open");
    await press("Escape");
    await expect(wait).toHaveText("After 24 hours");
  });

  await test.step("typing finds an option", async () => {
    await press("a");
    expect(await active()).toBe("After 7 days");
    await press("a");
    expect(await active()).toBe("After 30 days");
    await page.waitForTimeout(600);
    await keyboard.type("after 7");
    expect(await active()).toBe("After 7 days");
    await page.waitForTimeout(600);
    await press("Space");
    await expect(list).toHaveCount(0);
    await expect(wait).toHaveText("After 7 days");
  });

  await test.step("a list that scrolls opens at the current choice", async () => {
    const popover = page.locator(`[id="${await wait.getAttribute("aria-controls")}"]`);
    await popover.evaluate((element) => element.style.setProperty("max-height", "60px"));
    for (const open of [() => wait.click(), () => press("Enter"), () => press("ArrowDown")]) {
      await popover.evaluate((element) => (element.scrollTop = 0));
      await open();
      await expect(list.getByRole("option", { selected: true })).toBeInViewport({ ratio: 0.9, timeout: 2000 });
      await press("Escape");
    }
    await popover.evaluate((element) => element.style.removeProperty("max-height"));
  });

  await test.step("Tab takes the choice along to the next field", async () => {
    await press("ArrowDown", "ArrowUp", "Tab");
    await expect(wait).toHaveText("After 24 hours");
    await expect(list).toHaveCount(0);
    await expect(wait).not.toBeFocused();
    await branches.focus();
    await press("Enter", "End", "Enter");
    await expect(branches).toHaveText("Never");
    await expect(branches).toBeFocused();
  });

  await test.step("a click elsewhere or on the field closes it", async () => {
    await wait.click();
    await expect(list).toBeVisible();
    await wait.click();
    await expect(list).toHaveCount(0);
    await wait.click();
    await page.getByRole("heading", { name: "Storage" }).click();
    await expect(list).toHaveCount(0);
    await expect(wait).toHaveText("After 24 hours");
    await press("Escape");
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  });

  await octave.quit();
});

test("a decision becomes a brief without the rest of the discussion", async ({ lab }) => {
  const octave = await lab.open("brief");
  const { page } = octave;
  await octave.message.fill("Private draft");
  await octave.deliver(6);
  await page.getByRole("button", { name: "Allow once" }).click();
  await octave.deliver(3);
  await page.getByRole("button", { name: "Discussion menu" }).click();
  await page.getByRole("button", { name: "Decisions & brief history" }).click();
  await page.getByRole("button", { name: "Add a decision" }).click();
  await page.getByRole("textbox", { name: "Decision", exact: true }).fill("Wrong");
  await page.keyboard.press("ControlOrMeta+Enter");
  await onlyDialog(octave, "Handoff");
  await page.getByRole("button", { name: "Edit decision: Wrong" }).click();
  await page.getByRole("textbox", { name: "Decision", exact: true }).fill("A missing passenger type means adult.");
  await page.getByRole("textbox", { name: "Why" }).fill("Saved bookings stay valid.");
  await octave.screenshot("14-decision");
  await page.getByRole("textbox", { name: "Why" }).press("ControlOrMeta+Enter");
  await onlyDialog(octave, "Handoff");
  await page.getByRole("button", { name: "Add a decision" }).click();
  await page.getByRole("textbox", { name: "Decision", exact: true }).fill("Not meant");
  await page.getByRole("button", { name: "Add decision" }).click();
  await page.getByRole("button", { name: "Edit decision: Not meant" }).click();
  await page.getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await octave.page.getByRole("button", { name: "Edit brief" }).click();
  await page.getByRole("textbox", { name: "Goal" }).fill("Ask for the passenger type before showing a price.");
  await page.getByRole("textbox", { name: "Open questions" }).fill("Do groups need one type each?");
  await page.getByRole("textbox", { name: "Acceptance checks" }).fill("A booking without a type opens as before\nThe price waits for the type");
  await octave.screenshot("15-handoff");

  const target = join(lab.root, "brief.md");
  await octave.app.evaluate(({ clipboard, dialog }, filePath) => {
    clipboard.writeText = ((text: string) => Object.assign(globalThis, { copied: text })) as unknown as typeof clipboard.writeText;
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, target);
  await page.getByRole("button", { name: "Copy Markdown" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  await page.getByRole("button", { name: "Save as…" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const saved = readFileSync(target, "utf8");
  expect(await octave.app.evaluate(() => (globalThis as unknown as { copied: string }).copied)).toBe(saved);
  expect(saved).toContain("- A missing passenger type means adult.\n  - Why: Saved bookings stay valid.");
  expect(saved).toContain("- [ ] The price waits for the type");
  for (const absent of ["Private draft", "Checkout needs to know", "Some fares depend", "Agent diagnostics", checkoutRun, "/Users"]) expect(saved).not.toContain(absent);

  await page.getByRole("checkbox").uncheck();
  await expect(page.getByLabel("Brief preview")).not.toContainText("means adult");
  await octave.quit();

  const again = await lab.open("brief");
  await again.page.getByRole("button", { name: "Discussion menu" }).click();
  await again.page.getByRole("button", { name: "Decisions & brief history" }).click();
  await again.page.getByRole("button", { name: "Edit brief" }).click();
  await expect(again.page.getByRole("textbox", { name: "Goal" })).toHaveValue("Ask for the passenger type before showing a price.");
  await expect(again.page.getByRole("checkbox")).not.toBeChecked();
  await again.quit();
});

test("decisions that are too long for a new agent say so and keep the draft", async ({ lab }) => {
  const octave = await lab.open("overflow");
  const { page } = octave;
  await octave.row("Octave", "Agent diagnostics").click();
  await page.getByRole("button", { name: "Discussion menu" }).click();
  await page.getByRole("button", { name: "Decisions & brief history" }).click();
  await page.getByRole("button", { name: "Add a decision" }).click();
  await page.getByRole("textbox", { name: "Decision", exact: true }).fill("x".repeat(12_500));
  await page.getByRole("button", { name: "Add decision" }).click();
  await expect(page.getByRole("button", { name: /^Edit decision/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await octave.message.fill("Kept draft");
  await octave.message.press("ControlOrMeta+Enter");
  const reason = page.getByText("Decisions take 12,500 of 12,000 characters. Shorten or withdraw some in Handoff.");
  await expect(reason).toBeVisible();
  expect(await reason.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(octave.message).toHaveValue("Kept draft");
  await octave.screenshot("18-decisions-too-long");

  await page.getByRole("button", { name: "Discussion menu" }).click();
  await page.getByRole("button", { name: "Decisions & brief history" }).click();
  await page.getByRole("button", { name: /^Edit decision/ }).click();
  await page.getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByText("None yet.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await octave.message.press("ControlOrMeta+Enter");
  await expect(page.locator(".bubble")).toHaveText("Kept draft");
  await expect(octave.message).toHaveValue("");
  await octave.quit();
});

test("nothing moves when a reply ends or the pointer passes over it", async ({ lab }) => {
  const octave = await lab.open("still");
  const { page } = octave;
  // Without room for all of it, the thread has to move once the request folds up.
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(1280, 900));
  // A session that the person wrote to keeps its shortcut when its question goes.
  await page.evaluate((id) => (globalThis as unknown as { octave: OctaveBridge }).octave.saveDraft(id, "Later"), fixtureIds.checkout);
  await expect(page.locator(".recent-list .discussion")).toHaveCount(1);
  await octave.deliver(6);
  await expect(octave.permission).toBeVisible();
  await expect.poll(() => page.getByTestId("thread").evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
  const places = async () => {
    const boxes = await Promise.all(
      [octave.reply, page.locator(".bubble"), octave.message, field(page, "Model for this discussion"), page.getByRole("button", { name: "Send", exact: true }), octave.row("Octave", "Agent diagnostics")].map((part) => part.boundingBox()),
    );
    // A request that nobody can answer any more folds up, in the same place.
    const { x, y, width } = (await octave.permission.boundingBox())!;
    return [...boxes, { x, y, width }];
  };
  const before = await places();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("Stopped. What arrived until then is kept.")).toBeVisible();
  expectNear(await places(), before);
  await octave.reply.hover();
  await octave.row("Octave", "Agent diagnostics").hover();
  expectNear(await places(), before);
  await octave.quit();
});

test("long names stay inside a narrow window", async ({ lab }) => {
  const octave = await lab.open("names");
  const { page } = octave;
  const long = "Donaudampfschifffahrtsgesellschaftskapitän".repeat(3).slice(0, 120);
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(760, 600));
  await page.getByRole("button", { name: "New project" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("textbox", { name: "Project name" }).fill(long);
  await page.keyboard.press("Enter");
  await menu(octave, "Discussion menu", "Rename")();
  await page.getByRole("textbox", { name: "Discussion name" }).fill(long);
  await page.keyboard.press("Enter");
  await expect(rows(octave, long)).toHaveText(long);
  const isInside = () => page.locator("body").evaluate((body) => {
    const view = body.ownerDocument.defaultView!;
    return ["header .primary", ".column h1", ".composer .send", ".dialog .primary", ".dialog .close"].every((selector) => [...body.querySelectorAll(selector)].every((part) => part.getBoundingClientRect().right <= view.innerWidth && part.scrollWidth <= part.clientWidth && part.getBoundingClientRect().bottom <= view.innerHeight));
  });
  expect(await isInside()).toBe(true);
  await octave.screenshot("16-long-names");
  await openHandoff(page);
  expect(await isInside()).toBe(true);
  await octave.screenshot("17-narrow-handoff");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  expect(await isInside()).toBe(true);
  await octave.screenshot("18-narrow-projects");
  await octave.quit();
});

test("Settings uses the room of a large window, and keeps every section and its close button in reach in a small one", async ({ lab }) => {
  // With updates, the sidebar has all of its sections.
  const demo = updateCheckout(join(lab.root, "sample-app"));
  const octave = await lab.open("settings-size", { updates: { checkout: demo.checkout, revision: demo.installed } });
  const { page } = octave;
  await page.keyboard.press("ControlOrMeta+,");
  await onlyDialog(octave, "Settings");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const sidebar = dialog.getByRole("navigation", { name: "Settings" });
  const content = dialog.locator(".settings-page");
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  const sections = ["Agents", "Runners", "Projects", "Memory", "Notifications", "Storage", "Updates"];
  await expect(sidebar.getByRole("button")).toHaveCount(sections.length);

  // Layout sizes, because the dialog is still scaled while it fades in.
  const size = (locator: Locator) => locator.evaluate((element) => [element.offsetWidth, element.offsetHeight]);
  expect(await size(dialog)).toEqual([960, 680]);
  expect(await size(sidebar)).toEqual([194, 680]);
  await octave.screenshot("settings-large-agents");
  await sidebar.getByRole("button", { name: "Memory" }).click();
  await expect(content.getByRole("heading", { name: "Memory", exact: true })).toBeVisible();
  await octave.screenshot("settings-large-memory");

  // The smallest window, and the room it has left at 150%.
  for (const [width, height] of [[760, 480], [507, 320]] as const) {
    await octave.app.evaluate(({ BrowserWindow }, [w, h]) => {
      const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
      window!.setMinimumSize(1, 1);
      window!.setContentSize(w, h);
    }, [width, height] as const);
    await expect.poll(() => size(dialog)).toEqual([width - 48, height - 48]);
    expect(await size(sidebar)).toEqual([194, height - 48]);
    for (const name of sections) {
      const section = sidebar.getByRole("button", { name });
      await section.click();
      await expect(section).toHaveAttribute("aria-current", "true");
      await expect(section).toBeInViewport({ ratio: 1 });
      await expect(close).toBeInViewport({ ratio: 1 });
    }

    // A long page scrolls to its end, while the sidebar and the close button stay.
    await sidebar.getByRole("button", { name: "Memory" }).click();
    await expect(content.getByRole("heading", { name: "Memory", exact: true })).toBeVisible();
    await octave.screenshot(`settings-${width}-top`);
    await content.hover();
    await page.mouse.wheel(0, 5000);
    await expect.poll(() => content.evaluate((element) => element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true);
    expect(await dialog.evaluate((element) => [element.scrollTop, element.scrollHeight - element.clientHeight])).toEqual([0, 0]);
    await expect(close).toBeInViewport({ ratio: 1 });
    await octave.screenshot(`settings-${width}-end`);
  }
  await close.click();
  await expect(page.locator("dialog")).toHaveCount(0);
  await octave.quit();
});

test("a dialog closes on a click outside, and the page takes clicks while it fades", async ({ lab }) => {
  const octave = await lab.open("backdrop");
  const { page } = octave;
  const dialogs = page.locator("dialog");
  const outside = { x: 8, y: 300 };
  /** Holds a dialog that is closing, so the test does not depend on how long that takes. */
  const hold = () => dialogs.evaluateAll((all) => all.flatMap((element) => element.getAnimations({ subtree: true })).map((fade) => fade.pause()).length);
  const play = () => dialogs.evaluateAll((all) => all.flatMap((element) => element.getAnimations({ subtree: true })).forEach((fade) => fade.play()));

  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();

  // A drag that starts inside is a text selection, not a click outside.
  const heading = (await page.getByRole("heading", { name: "Agents" }).boundingBox())!;
  await page.mouse.move(heading.x + 5, heading.y + 5);
  await page.mouse.down();
  await page.mouse.move(outside.x, outside.y);
  await page.mouse.up();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();

  // With a list open, a click outside closes only that list.
  await field(page, "Default model").click();
  await expect(modelPicker(page, "Default model")).toBeVisible();
  await page.mouse.click(outside.x, outside.y);
  await expect(modelPicker(page, "Default model")).toHaveCount(0);
  await page.waitForTimeout(400); // Longer than a fade, so a dialog that was closing is gone.
  await onlyDialog(octave, "Settings");

  await page.mouse.click(outside.x, outside.y);
  expect(await hold()).toBeGreaterThan(0);
  // The page takes clicks while the dialog still fades.
  await openHandoff(page);
  await expect(page.getByRole("dialog", { name: "Handoff" })).toBeVisible();
  await play();
  await expect(dialogs).toHaveCount(1);

  await page.mouse.click(outside.x, outside.y);
  await expect(dialogs).toHaveCount(0);

  // A dialog opened from another one returns to it.
  await page.getByRole("button", { name: "Discussion menu" }).click();
  await page.getByRole("button", { name: "Decisions & brief history" }).click();
  await page.getByRole("button", { name: "Add a decision" }).click();
  await expect(page.getByRole("dialog", { name: "Decision" })).toBeVisible();
  await expect(dialogs).toHaveCount(1);
  await page.mouse.click(outside.x, outside.y);
  await expect(page.getByRole("dialog", { name: "Handoff" })).toBeVisible();
  await expect(dialogs).toHaveCount(1);
  await page.mouse.click(outside.x, outside.y);
  await expect(dialogs).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press("ControlOrMeta+,");
  await expect(dialogs).toHaveCount(1);
  await page.mouse.click(outside.x, outside.y);
  await expect(dialogs).toHaveCount(0);
  await octave.quit();
});

test("a click outside keeps a dialog with unsaved changes", async ({ lab }) => {
  const octave = await lab.open("unsaved");
  const { page } = octave;
  const dialog = page.locator("dialog[open]");
  const clickOutside = () => page.mouse.click(8, 300);
  /** Changed, it stays. Changed back, it closes. */
  const check = async (name: string, change: () => Promise<void>, undo: () => Promise<void>) => {
    await onlyDialog(octave, name);
    await change();
    await clickOutside();
    await page.waitForTimeout(400); // Longer than a fade, so a dialog that was closing is gone.
    await expect(dialog).toHaveAttribute("aria-label", name);
    await undo();
    await clickOutside();
  };

  await menu(octave, "Discussion menu", "Show in other projects…")();
  const project = page.getByRole("checkbox").first();
  await check("Show in other projects", () => project.click(), () => project.click());
  await expect(page.locator("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Discussion menu" }).click();
  await page.getByRole("button", { name: "Decisions & brief history" }).click();
  await page.getByRole("button", { name: "Add a decision" }).click();
  const why = page.getByRole("textbox", { name: "Why" });
  await check("Decision", () => why.fill("Kept"), () => why.fill(""));
  await onlyDialog(octave, "Handoff");

  // Escape is deliberate, so it still discards.
  await page.getByRole("button", { name: "Add a decision" }).click();
  await why.fill("Discarded");
  await page.keyboard.press("Escape");
  await onlyDialog(octave, "Handoff");
  await octave.quit();
});

test("a double click opens or closes a dialog only once", async ({ lab }) => {
  const octave = await lab.open("double");
  const { page } = octave;
  const titles = await page.locator(".discussion .title").allTextContents();
  const button = (await page.getByRole("button", { name: "Settings" }).boundingBox())!;
  await page.mouse.dblclick(button.x + 20, button.y + 10);
  await onlyDialog(octave, "Settings");
  await page.waitForTimeout(400); // Longer than a fade, so a dialog that was closing is gone.
  await onlyDialog(octave, "Settings");

  // The second click must not reach what lies behind the shade.
  const behind = (await page.getByRole("button", { name: "New discussion", exact: true }).first().boundingBox())!;
  await page.mouse.dblclick(behind.x + 20, behind.y + 10);
  await expect(page.locator("dialog")).toHaveCount(0);
  await page.waitForTimeout(400);
  expect(await page.locator(".discussion .title").allTextContents()).toEqual(titles);

  // From a dialog that returns to another one, it goes back one step.
  await page.getByRole("button", { name: "Discussion menu" }).click();
  await page.getByRole("button", { name: "Decisions & brief history" }).click();
  await page.getByRole("button", { name: "Add a decision" }).click();
  await onlyDialog(octave, "Decision");
  await page.mouse.dblclick(8, 300);
  await page.waitForTimeout(400);
  await onlyDialog(octave, "Handoff");
  await octave.quit();
});

test("new discussion waits for confirmation from the sidebar or shortcut", async ({ lab }) => {
  const octave = await lab.open("new-discussion");
  const { page } = octave;
  const before = await page.locator(".discussion").count();
  await page.locator(".new-discussion").click();
  await onlyDialog(octave, "New discussion");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator(".discussion")).toHaveCount(before);
  await page.keyboard.press("ControlOrMeta+n");
  await onlyDialog(octave, "New discussion");
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator(".discussion")).toHaveCount(before);
  await page.keyboard.press("ControlOrMeta+n");
  await onlyDialog(octave, "New discussion");
  await page.getByRole("navigation", { name: "Project" }).getByRole("button", { name: "OES" }).click();
  await chooseModel(page, "Model", "Brief");
  await expect(field(page.locator("dialog"), "Thinking level")).toHaveCount(0);
  await page.getByRole("button", { name: "Create discussion" }).click();
  await expect(field(page, "Model for this discussion")).toHaveText("Brief");
  await expect(octave.row("OES", "New discussion")).toHaveAttribute("aria-current", "true");
});

test("new discussion keeps a draft for each project and mode across shortcuts, resizing and implementation", async ({ lab }) => {
  const octave = await lab.open("discussion-keys");
  const { page } = octave;
  await page.keyboard.press("ControlOrMeta+n");
  const prompt = page.getByLabel("First message");
  await expect(prompt).toBeFocused();
  await octave.screenshot("discussion-empty");
  const picks = page.locator("dialog nav button");
  await page.keyboard.press("ControlOrMeta+1");
  await prompt.fill("Review the draft.");
  await page.keyboard.press("ControlOrMeta+ArrowUp");
  await expect(picks.last()).toHaveAttribute("aria-pressed", "true");
  await expect(prompt).toHaveValue("");
  await expect(prompt).toBeFocused();
  await page.keyboard.type("Another project.");
  await page.keyboard.press("ControlOrMeta+ArrowDown");
  await expect(prompt).toHaveValue("Review the draft.");
  await expect(picks.first()).toHaveAttribute("aria-pressed", "true");
  await expect(prompt).toBeFocused();
  const divider = page.getByRole("separator", { name: "Project sidebar width" });
  await divider.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "184");
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + 6, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 65, box.y + 40);
  await page.mouse.up();
  await expect(divider).toHaveAttribute("aria-valuenow", "243");
  await page.mouse.move(10, 10);
  await prompt.focus();
  await octave.screenshot("discussion-resized");
  await divider.dblclick();
  await expect(divider).toHaveAttribute("aria-valuenow", "176");
  await page.keyboard.press("ControlOrMeta+i");
  await expect(page.getByLabel("Implementation goal")).toHaveValue("");
  await expect(page.getByLabel("Implementation goal")).toBeFocused();
  await page.keyboard.type("Shorten the draft.");
  await octave.screenshot("discussion-implementation");
  // Without a repository, there is nothing to start in yet.
  await expect(page.getByRole("button", { name: "Start implementation" })).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByLabel("Implementation goal")).toHaveValue("Shorten the draft.");
  await page.keyboard.press("ControlOrMeta+i");
  await expect(prompt).toHaveValue("Review the draft.");
  await expect(picks.first()).toHaveAttribute("aria-pressed", "true");
  await expect(prompt).toBeFocused();
});

test("new discussion sends the initial prompt once with the chosen model", async ({ lab }) => {
  const octave = await lab.open("initial-prompt");
  const { page } = octave;
  await page.locator(".new-discussion").click();
  const prompt = page.getByLabel("First message");
  await expect(prompt).toBeFocused();
  await page.getByRole("navigation", { name: "Project" }).getByRole("button", { name: "OES" }).click();
  await prompt.fill("Review the draft.\nList three questions.");
  await chooseModel(page, "Model", "Detailed");
  await choose(page.locator("dialog"), "Thinking level", "High");
  await expect(prompt).toBeFocused();
  await expect(page.locator("dialog .primary kbd")).toHaveText(process.platform === "darwin" ? "⌘↵" : "Ctrl+↵");
  await octave.screenshot("discussion-send");
  await prompt.press("ControlOrMeta+Enter");
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(field(page, "Model for this discussion")).toHaveText("Detailed");
  await expect(field(page, "Thinking level")).toHaveText("High");
  await expect(octave.row("OES", "Review the draft.")).toHaveAttribute("aria-current", "true");
  await expect(page.getByText("Review the draft. List three questions.", { exact: true })).toHaveCount(1);
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
});

test("new discussion keeps the initial prompt as a draft when the agent is unavailable", async ({ lab }) => {
  const octave = await lab.open("initial-draft");
  const { page } = octave;
  await octave.controlAgent({ type: "set-available", backendId: "sample", isAvailable: false });
  await page.keyboard.press("ControlOrMeta+n");
  const prompt = page.getByLabel("First message");
  await prompt.fill("What should we check first?");
  await expect(page.getByRole("button", { name: "Create with draft" })).toBeVisible();
  await prompt.press("ControlOrMeta+Enter");
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(octave.message).toHaveValue("What should we check first?");
  await page.reload();
  await page.locator(".discussion").filter({ hasText: "New discussion" }).first().click();
  await expect(octave.message).toHaveValue("What should we check first?");
});

test("the lists of a new discussion open by shortcut, group their models and follow the keys", async ({ lab }) => {
  const octave = await lab.open("discussion-lists");
  const { page } = octave;
  await page.keyboard.press("ControlOrMeta+n");
  const prompt = page.getByLabel("First message");
  await prompt.fill("Review the draft.");
  const model = field(page, "Model");
  const level = field(page.locator("dialog"), "Thinking level");
  const list = modelPicker(page, "Model");
  const line = (name: string | RegExp) => list.getByRole("button", { name, exact: true });

  await test.step("the shortcut opens the grouped list, and Escape closes nothing else", async () => {
    await prompt.press("ControlOrMeta+Shift+m");
    await expect(line(/^Project default/)).toBeFocused();
    await expect(list.getByRole("group", { name: "Sample agent", exact: true }).getByRole("button", { name: "Detailed", exact: true })).toBeVisible();
    await expect(list).not.toContainText("Choose later");
    await octave.screenshot("discussion-model-list");
    await page.keyboard.press("ControlOrMeta+n");
    await expect(list).toBeVisible();
    await expect(prompt).toHaveValue("Review the draft.");
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(model).toBeFocused();
    await onlyDialog(octave, "New discussion");
  });

  await test.step("the keys cross from one group to the next and back", async () => {
    await model.press("ArrowDown");
    await expect(line(/^Project default/)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(list.getByText("All models")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(line("Sample agent default")).toBeFocused();
    await page.keyboard.press("End");
    await expect(line("Sample without options")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(line(/^Project default/)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(line("Sample without options")).toBeFocused();
    await page.keyboard.type("deta");
    await expect(line("Detailed")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(line("Pin Detailed")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(line("Brief")).toBeFocused();
    await page.keyboard.press("ArrowDown");
  });

  await test.step("sending waits while a list is open, and Enter chooses and returns to the message", async () => {
    await page.keyboard.press("ControlOrMeta+Enter");
    await onlyDialog(octave, "New discussion");
    await expect(list).toBeVisible();
    await expect(model).not.toContainText("Brief");
    await page.keyboard.press("Enter");
    await expect(list).toBeHidden();
    await expect(model).toContainText("Detailed");
    await expect(prompt).toBeFocused();
  });

  await test.step("the second shortcut moves on to the other list", async () => {
    await page.keyboard.press("ControlOrMeta+Shift+m");
    await expect(list).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Shift+l");
    await expect(list).toBeHidden();
    await expect(level).toBeFocused();
    await expect(page.getByRole("listbox", { name: "Thinking level", exact: true })).toBeVisible();
    await octave.screenshot("discussion-thinking-list");
    await page.keyboard.type("high");
    await page.keyboard.press("Enter");
    await expect(level).toContainText("High");
    await expect(prompt).toBeFocused();
  });

  await test.step("an agent that is not available leaves the list, and only the chosen model stays in view", async () => {
    await octave.controlAgent({ type: "set-available", backendId: "sample", isAvailable: false });
    await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.refreshCatalog());
    await model.click();
    await expect(line("Brief")).toHaveCount(0);
    const chosen = list.getByRole("group", { name: "Current model" }).getByRole("button", { name: /Detailed/ });
    await expect(chosen).toBeDisabled();
    await octave.screenshot("discussion-model-unavailable");
    await page.keyboard.press("End");
    await expect(line("Sample without options")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(model).toContainText("Detailed");
  });
  await octave.quit();
});

test("the lists of a new discussion stay in view and within reach in the smallest window and as if zoomed in", async ({ lab }) => {
  const octave = await lab.open("discussion-lists-small");
  const { page } = octave;
  await page.keyboard.press("ControlOrMeta+n");
  const hint = field(page, "Model").locator("kbd");
  // The smallest window, and the room it has left at 150%. Screenshots are cut off when the page itself is zoomed.
  for (const [width, height] of [[760, 480], [507, 320]] as const) {
    await octave.app.evaluate(({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
      window!.setMinimumSize(1, 1);
      window!.setSize(size[0]!, size[1]!);
    }, [width, height]);
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth)).toBe(width);
    if (width < 700) await expect(hint).toBeHidden();
    await octave.screenshot(`discussion-small-${width}`);
    for (const label of ["Model", "Thinking level"]) {
      await field(page.locator("dialog"), label).click();
      const list = label === "Model" ? modelPicker(page, label) : page.getByRole("listbox", { name: label, exact: true });
      await expect(list).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("End");
      await expect(label === "Model" ? list.locator(".model:enabled").last() : list.getByRole("option").last()).toBeInViewport({ ratio: 0.98 });
      await octave.screenshot(`discussion-small-${width}-${label === "Model" ? "model" : "thinking"}`);
      await page.keyboard.press("Escape");
    }
    await expect(page.locator("dialog .primary")).toBeInViewport({ ratio: 1 });
  }
  await octave.quit();
});

/** A real picture, drawn in the window, arrives like one from the clipboard or from a folder. */
const give = (target: Locator, how: "paste" | "drop", name: string, size?: number, [width, height, color] = [320, 200, "#5b5bd6"] as [number, number, string]) =>
  target.evaluate(async (element, [how, name, size, width, height, color]) => {
    const view = globalThis as any;
    const canvas = new view.OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    context.fillStyle = color;
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#f5b83d";
    context.fillRect(width / 2 - 50, height / 2 - 50, 100, 100);
    const data = new view.DataTransfer();
    data.items.add(size ? new File([new Uint8Array(size)], name) : new File([await canvas.convertToBlob()], name, { type: "image/png" }));
    const options = { bubbles: true, cancelable: true };
    element.dispatchEvent(how === "paste" ? new view.ClipboardEvent("paste", { ...options, clipboardData: data }) : new view.DragEvent("drop", { ...options, dataTransfer: data }));
  }, [how, name, size, width, height, color] as const);

/** The thumbnails and their remove buttons stay inside the part of the row that shows, at any size of the dialog around them. */
const expectUnclipped = (list: Locator) => expect.poll(() => list.evaluate((element) => {
  const area = element.getBoundingClientRect();
  const parts = [...element.querySelectorAll(".attachment-image, .attachment-image button")].map((part) => part.getBoundingClientRect());
  return parts.length > 0 && element.scrollWidth <= element.clientWidth && parts.every(({ left, top, right }) => left >= area.left && top >= area.top && right <= area.right);
})).toBe(true);

test("new discussion sends pasted, picked and dropped files with the first message", async ({ lab }) => {
  const octave = await lab.open("initial-attachments");
  const { page } = octave;
  await page.locator(".new-discussion").click();
  const dialog = page.locator("dialog");
  const prompt = page.getByLabel("First message");
  const remove = (name: string) => dialog.getByRole("button", { name: `Remove ${name}` });
  await octave.screenshot("attachments-empty");
  await prompt.fill("Compare these layouts.");
  await give(prompt, "paste", "image.png");
  await expect(dialog.getByRole("button", { name: "Preview image.png" }).locator("img")).toHaveJSProperty("naturalWidth", 112);
  await expect(prompt).toHaveValue("Compare these layouts.");
  await expect(prompt).toBeFocused();

  const choice = page.waitForEvent("filechooser");
  await dialog.locator("footer").getByRole("button", { name: "Attach files", exact: true }).click();
  await (await choice).setFiles(["notes.txt", "discard.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) })));
  await expect(remove("notes.txt")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Preview notes.txt" })).toHaveCount(0);
  await remove("discard.txt").click();
  await expect(remove("discard.txt")).toHaveCount(0);
  // Anywhere in the dialog, not only on the text.
  await give(dialog.locator("footer"), "drop", "a-much-longer-name-for-the-second-layout.png");
  await expect(remove("a-much-longer-name-for-the-second-layout.png")).toBeVisible();
  await octave.screenshot("attachments-added");

  await give(prompt, "paste", "large.bin", maxAttachmentBytes + 1);
  await expect(dialog.getByText("Choose files up to 25 MB each.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^Remove / })).toHaveCount(3);
  await octave.screenshot("attachments-too-large");

  await test.step("they stay with their own prompt across projects and modes", async () => {
    await page.keyboard.press("ControlOrMeta+ArrowDown");
    await expect(dialog.getByRole("button", { name: /^Remove / })).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+ArrowUp");
    await expect(dialog.getByRole("button", { name: /^Remove / })).toHaveCount(3);
    await page.keyboard.press("ControlOrMeta+i");
    await page.getByLabel("Implementation goal").fill("Build the first layout.");
    await give(page.getByLabel("Implementation goal"), "paste", "goal.png");
    await expect(remove("goal.png")).toBeVisible();
    await expect(remove("goal.png")).toBeEnabled();
    await octave.screenshot("attachments-implementation");
    await page.keyboard.press("ControlOrMeta+i");
    await expect(remove("image.png")).toBeEnabled();
  });

  await page.setViewportSize({ width: 480, height: 620 });
  await octave.screenshot("attachments-narrow");
  await page.setViewportSize({ width: 1280, height: 800 });
  await prompt.press("ControlOrMeta+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(octave.row("OES", "Compare these layouts.")).toHaveAttribute("aria-current", "true");
  const sent = await page.evaluate(async () => (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).entries.filter(({ role, text }) => role === "user" && text.startsWith("Compare these layouts.")).map(({ text }) => text));
  expect(sent).toHaveLength(1);
  const { files } = splitAttachments(sent[0]!);
  expect(files.map(({ name }) => name)).toEqual(["image.png", "notes.txt", "a-much-longer-name-for-the-second-layout.png"]);
  const stored = files.map(({ id, name }) => readFileSync(join(octave.launch.profile.root, "data", "attachments", id, name)));
  expect(stored[0]!.subarray(1, 4).toString()).toBe("PNG");
  expect(stored[1]!.toString()).toBe("notes.txt");
});

test("images in New Discussion open in a preview and leave one by one, and the draft stays", async ({ lab }) => {
  const octave = await lab.open("image-previews");
  const { page } = octave;
  await page.locator(".new-discussion").click();
  const area = page.locator("dialog.discussion-start");
  const prompt = page.getByLabel("First message");
  const shot = (name: string) => octave.screenshot(`new-${name}`);
  const open = (name: string) => area.getByRole("button", { name: `Preview ${name}` });
  const remove = (name: string) => area.getByRole("button", { name: `Remove ${name}` });
  const preview = page.getByRole("dialog", { name: "Image preview" });
  const shown = (name: string) => preview.getByRole("img", { name });
  const names = () => area.locator(".attachment-image .open").evaluateAll((all) => all.map((one) => one.title));

  await prompt.fill("Compare these layouts.");
  await give(prompt, "paste", "wide.png", undefined, [640, 160, "#5b5bd6"]);
  await expect(open("wide.png")).toBeVisible();
  await give(prompt, "drop", "tall.png", undefined, [150, 600, "#2f8f6b"]);
  await expect(open("tall.png")).toBeVisible();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#c2577a"/></svg>';
  await area.locator('input[type="file"]').setInputFiles([
    { name: "shape.svg", mimeType: "image/svg+xml", buffer: Buffer.from(svg) },
    { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a picture") },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") },
  ]);
  // Closing the file picker without a choice sends the same event as Escape in a dialog.
  await area.locator('input[type="file"]').evaluate((input) => input.dispatchEvent(new Event("cancel", { bubbles: true })));
  await expect(area.locator(".attachment-image img")).toHaveCount(3);
  // Until it has been read, it stands among the images.
  await expect(open("broken.png")).toHaveCount(0);
  expect(await names()).toEqual(["wide.png", "tall.png", "shape.svg"]);
  await expect(remove("broken.png")).toBeVisible();
  await expectUnclipped(area.locator(".attachment-list .images"));
  await test.step("other files stand below all images, whatever the order they came in", async () => {
    await give(prompt, "paste", "late.png");
    await expect(area.locator(".images .attachment-image img")).toHaveCount(4);
    await expect(area.locator(".files button")).toHaveText(["broken.png", "notes.txt"]);
    const images = (await area.locator(".images .attachment-image").last().boundingBox())!;
    expect((await area.locator(".files button").first().boundingBox())!.y).toBeGreaterThanOrEqual(images.y + images.height);
    await shot("thumbnails");
    await remove("late.png").click();
    expect(await names()).toEqual(["wide.png", "tall.png", "shape.svg"]);
    await expect(area.locator(".files button")).toHaveText(["broken.png", "notes.txt"]);
  });
  await open("wide.png").hover();
  await shot("hover");

  for (const [name, width, height, close] of [["tall.png", 150, 600, "Escape"], ["wide.png", 640, 160, "Close"]] as const) {
    await open(name).click();
    await expect(shown(name)).toHaveJSProperty("naturalWidth", width);
    await expect(shown(name)).toHaveJSProperty("naturalHeight", height);
    await shot(`preview-${name.slice(0, 4)}`);
    if (close === "Escape") await page.keyboard.press("Escape");
    else await preview.getByRole("button", { name: "Close" }).click();
    await expect(preview).toHaveCount(0);
    await expect(area).toBeVisible();
    await expect(open(name)).toBeFocused();
    await expect(prompt).toHaveValue("Compare these layouts.");
    expect(await names()).toEqual(["wide.png", "tall.png", "shape.svg"]);
  }

  await test.step("the preview moves between the images, in the order they were attached", async () => {
    const name = preview.locator(".heading strong");
    const count = preview.locator(".count");
    await prompt.press("ArrowLeft");
    const cursor = () => prompt.evaluate((field) => (field as unknown as { selectionStart: number }).selectionStart);
    const before = await cursor();
    await open("wide.png").click();
    await expect(count).toHaveText("1 of 3");
    expect(await preview.locator(".filmstrip button").evaluateAll((all) => all.map((one) => one.title))).toEqual(["wide.png", "tall.png", "shape.svg"]);
    await page.keyboard.press("ArrowRight");
    await expect(name).toHaveText("tall.png");
    await expect(shown("tall.png")).toHaveJSProperty("naturalWidth", 150);
    await shot("preview-strip");
    await preview.getByRole("button", { name: "Show shape.svg" }).click();
    await expect(shown("shape.svg")).toBeVisible();
    await expect(count).toHaveText("3 of 3");
    await page.keyboard.press("ArrowLeft");
    await expect(name).toHaveText("tall.png");
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(area).toBeVisible();
    await expect(prompt).toHaveValue("Compare these layouts.");
    expect(await cursor()).toBe(before);
  });

  await test.step("with the keyboard, and nothing reaches the draft behind the preview", async () => {
    await prompt.focus();
    await open("wide.png").focus();
    await page.keyboard.press("Tab");
    await expect(remove("wide.png")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(open("tall.png")).toBeFocused();
    await shot("focus");
    await page.keyboard.press("Enter");
    await expect(shown("tall.png")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Enter");
    await give(preview.getByRole("button", { name: "Close" }), "paste", "stray.png");
    await give(shown("tall.png"), "drop", "stray.png");
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(prompt).toHaveValue("Compare these layouts.");
    expect(await names()).toEqual(["wide.png", "tall.png", "shape.svg"]);
    await remove("tall.png").focus();
    await page.keyboard.press("Enter");
    await expect(open("tall.png")).toHaveCount(0);
    expect(await names()).toEqual(["wide.png", "shape.svg"]);
    await expect(preview).toHaveCount(0);
  });

  // Enough for a second row, with thumbnails at each edge.
  for (let index = 0; index < 12; index += 1) {
    await give(prompt, "paste", `more-${index}.png`);
    await expect(open(`more-${index}.png`)).toBeVisible();
  }
  await expect(area.locator(".attachment-image img")).toHaveCount(14);
  await expectUnclipped(area.locator(".attachment-list .images"));
  await shot("many");
  await page.setViewportSize({ width: 480, height: 620 });
  await expectUnclipped(area.locator(".attachment-list .images"));
  await expect(area.getByRole("button", { name: "Create and send" })).toBeInViewport({ ratio: 1 });
  await shot("narrow");
  await page.setViewportSize({ width: 1280, height: 800 });
  for (let index = 0; index < 12; index += 1) await remove(`more-${index}.png`).click();

  await prompt.press("ControlOrMeta+Enter");
  const request = page.locator(".request").last();
  await expect(request).toContainText("Compare these layouts.");
  await expect(request.locator(".attachment-image img")).toHaveCount(2);
  expect(await request.locator(".attachment-image .open").evaluateAll((all) => all.map((one) => one.title))).toEqual(["wide.png", "shape.svg"]);
  expect(await request.innerHTML()).not.toMatch(/\.octave|Attachment:/);
  await expect(request.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await expect(request.locator(".attachment-file")).toHaveText(["broken.png", "notes.txt"]);
  const images = (await request.locator(".attachment-list").boundingBox())!;
  expect((await request.getByText("Compare these layouts.").boundingBox())!.y).toBeGreaterThanOrEqual(images.y + images.height);
  await shot("sent");
  await request.getByRole("button", { name: "Preview wide.png" }).click();
  await expect(shown("wide.png")).toHaveJSProperty("naturalWidth", 640);
  await expect(preview.locator(".count")).toHaveText("1 of 2");
  await page.keyboard.press("ArrowRight");
  await expect(shown("shape.svg")).toBeVisible();
  await expect(preview.getByRole("button", { name: "Download shape.svg" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
});

/** The same component as in New Discussion, so only what the composer adds: its own draft, focus, room and message. */
test("an image in the session composer opens in a preview, fits and is sent", async ({ lab }) => {
  const octave = await lab.open("composer-images");
  const { page } = octave;
  // Nobody works in this one, so the message starts a reply.
  await octave.row("Octave", "Agent diagnostics").click();
  const area = page.locator(".composer");
  const preview = page.getByRole("dialog", { name: "Image preview" });
  const open = (name: string) => area.getByRole("button", { name: `Preview ${name}` });
  await octave.message.fill("Compare these layouts.");
  await give(octave.message, "paste", "wide.png", undefined, [640, 160, "#5b5bd6"]);
  await give(octave.message, "drop", "tall.png", undefined, [150, 600, "#2f8f6b"]);
  await expect(area.locator(".attachment-image img")).toHaveCount(2);
  await open("wide.png").click();
  await expect(preview.getByRole("img", { name: "wide.png" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(preview.getByRole("img", { name: "tall.png" })).toBeVisible();
  await expect(preview.locator(".count")).toHaveText("2 of 2");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(open("wide.png")).toBeFocused();
  await expect(octave.message).toHaveValue("Compare these layouts.");
  await area.getByRole("button", { name: "Remove tall.png" }).click();
  await expect(area.locator(".attachment-image img")).toHaveCount(1);
  await page.setViewportSize({ width: 480, height: 620 });
  await expectUnclipped(area.locator(".attachment-list .images"));
  await expect(area.getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
  await octave.screenshot("composer-narrow");
  await page.setViewportSize({ width: 1280, height: 800 });
  await octave.message.press("ControlOrMeta+Enter");
  const request = page.locator(".request").last();
  await expect(request).toContainText("Compare these layouts.");
  await expect(request.locator(".attachment-image .open")).toHaveCount(1);
  await request.getByRole("button", { name: "Preview wide.png" }).click();
  await expect(preview.getByRole("img", { name: "wide.png" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
});

test("a new discussion with only an image is named after it, and stays a draft without an agent", async ({ lab }) => {
  const octave = await lab.open("attachment-only");
  const { page } = octave;
  const start = async () => {
    await page.locator(".new-discussion").click();
    await give(page.getByLabel("First message"), "paste", "image.png");
    await expect(page.locator("dialog").getByRole("button", { name: "Remove image.png" })).toBeVisible();
  };
  await start();
  await page.getByRole("button", { name: "Create and send" }).click();
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(octave.row("OES", "image.png")).toHaveAttribute("aria-current", "true");

  await octave.controlAgent({ type: "set-available", backendId: "sample", isAvailable: false });
  await start();
  await page.getByRole("button", { name: "Create with draft" }).click();
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(octave.message).toHaveValue("");
  await expect(page.locator(".composer").getByRole("button", { name: "Remove image.png" })).toBeVisible();
});

/** Stands between the window and the core for the next message only. "refuse" never asks the core, "lose" keeps its answer. */
const disturbNextSubmit = ({ app }: Instance, how: "refuse" | "lose") =>
  app.evaluate(({ ipcMain }, [channel, disturbance]) => {
    type Handler = (event: unknown, command: { type: string }) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    const original = handlers.get(channel!)!;
    handlers.set(channel!, async (event, command) => {
      if (command.type !== "message.submit") return original(event, command);
      handlers.set(channel!, original);
      if (disturbance === "refuse") return { status: "rejected", reason: "knowledge-changed" };
      await original(event, command);
      throw new Error("The answer got lost");
    });
  }, [channels.command, how]);

for (const { how, warning } of [
  { how: "refuse", warning: "Project knowledge changed at that moment, so nothing was sent. Send it again." },
  { how: "lose", warning: "Could not confirm sending. Check the discussion before retrying." },
] as const) {
  test(`an initial prompt can be sent again after the core did "${how}" it, and arrives once`, async ({ lab }) => {
    const octave = await lab.open(`initial-${how}`);
    const { page } = octave;
    const text = "Which option is simpler?";
    await disturbNextSubmit(octave, how);
    await page.locator(".new-discussion").click();
    await page.getByLabel("First message").fill(text);
    await page.getByRole("button", { name: "Create and send" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    const alert = page.locator(".conversation > header [role=alert]");
    await expect(alert).toHaveText(warning);
    await expect(octave.message).toHaveValue(text);
    // A lost acknowledgement must survive the composer being unmounted.
    await octave.row("Octave", "Agent diagnostics").click();
    await page.locator(".discussion").filter({ hasText: /New discussion|Which option is simpler/ }).first().click();
    await expect(octave.message).toHaveValue(text);

    await octave.message.press("ControlOrMeta+Enter");
    await expect(octave.message).toHaveValue("");
    await expect(alert).toHaveCount(0);
    const sent = page.locator(".request").filter({ hasText: text });
    await expect(sent).toHaveCount(1);
    // Nothing that was sent comes back as a draft.
    await page.reload();
    await page.locator(".discussion").filter({ hasText: /New discussion|Which option is simpler/ }).first().click();
    await expect(sent).toHaveCount(1);
    await expect(octave.message).toHaveValue("");
    await octave.quit();
  });
}

test("an explicit default title stays distinct from a reusable placeholder", async ({ lab }) => {
  const octave = await lab.open("explicit-title");
  const { page } = octave;
  await octave.row("OES", "Passenger types").click();
  const create = async (title: string) => {
    if (title) {
      await page.evaluate(([projectId, name]) => (globalThis as unknown as { octave: OctaveBridge }).octave.createDiscussion(crypto.randomUUID(), projectId, name), [fixtureIds.oes, title] as const);
      await octave.row("OES", title).click();
      return;
    }
    await page.locator(".new-discussion").click();
    await page.getByRole("button", { name: "Create discussion" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
  };
  await create("New discussion");
  await expect(page.locator(".first-thought")).toHaveCount(0);
  await create("");
  await expect(page.locator(".first-thought")).toBeVisible();
  await create("");
  await expect(octave.row("OES", "New discussion")).toHaveCount(2);
  await create("Separate topic");
  await expect(octave.row("OES", "New discussion")).toHaveCount(2);
  await expect(rows(octave, "OES").first()).toHaveText("Separate topic");
  await expect(octave.row("OES", "Separate topic")).toHaveAttribute("aria-current", "true");
});

test("notification clicks wait for the user to finish with a dialog", async ({ lab }) => {
  const octave = await lab.open("notification-dialog");
  const { page } = octave;
  const original = octave.row("OES", "Passenger types");
  await original.click();
  await page.locator(".new-discussion").click();
  await page.locator("#discussion-prompt").fill("Unsaved work");
  await octave.app.evaluate(({ BrowserWindow }, { channel, id }) => {
    BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.webContents.send(channel, id);
  }, { channel: channels.notificationClicked, id: fixtureIds.diagnostics });
  await expect(page.locator("#discussion-prompt")).toHaveValue("Unsaved work");
  await expect(original).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(octave.row("Octave", "Agent diagnostics")).toHaveAttribute("aria-current", "true");
});

test("reorder discussions within one project without opening them", async ({ lab }) => {
  const octave = await lab.open("order");
  const { page } = octave;
  const titles = rows(octave, "Octave");
  const original = ["Agent diagnostics", "Passenger types"];
  await expect(titles).toHaveText(original);
  const first = octave.row("Octave", original[0]!);
  const box = (await first.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const list = page.getByRole("region", { name: "Octave" }).getByRole("list");
  const bounds = await list.boundingBox();
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const delta of [10, 20, 29, 21, 12, 24, 35]) {
    await page.mouse.move(x, y + delta, { steps: 4 });
    expectNear((await first.boundingBox())!.y, box.y + delta, 3);
    expectNear(await list.boundingBox(), bounds);
  }
  await page.mouse.up();
  await expect(titles).toHaveText(original.toReversed());
  await expect(first).toHaveAttribute("aria-current", "false");
  await octave.quit();

  const again = await lab.open("order");
  await expect(rows(again, "Octave")).toHaveText(original.toReversed());
  await expect(rows(again, "OES")).toHaveText("Passenger types");
  const bottom = again.row("Octave", original[0]!);
  await bottom.hover();
  await again.page.mouse.down();
  await again.page.mouse.move(x, y, { steps: 8 });
  await again.page.keyboard.press("Escape");
  await again.page.mouse.up();
  await expect(rows(again, "Octave")).toHaveText(original.toReversed());
  // The cancelled row glides back from the drop point. Grabbing it there would leave no distance to drag.
  await expect.poll(() => bottom.evaluate((row) => row.closest("li").getAnimations().length)).toBe(0);
  await bottom.hover();
  await again.page.mouse.down();
  await again.page.mouse.move(x, y, { steps: 8 });
  await again.page.mouse.up();
  await expect(rows(again, "Octave")).toHaveText(original);
  await bottom.press("Alt+ArrowDown");
  await expect(rows(again, "Octave")).toHaveText(original.toReversed());
  await bottom.press("Alt+ArrowUp");
  await expect(rows(again, "Octave")).toHaveText(original);

  await bottom.press("Alt+ArrowDown");
  for (const title of ["First topic", "Second topic"]) {
    await again.page.getByRole("button", { name: "Octave menu" }).click();
    await again.page.getByRole("region", { name: "Octave" }).getByRole("button", { name: "New discussion" }).click();
    await again.page.getByRole("button", { name: "Create discussion" }).click();
    await expect(again.page.locator("dialog")).toHaveCount(0);
    await menu(again, "Discussion menu", "Rename")();
    await again.page.getByRole("textbox", { name: "Discussion name" }).fill(title);
    await again.page.keyboard.press("Enter");
    await expect(rows(again, "Octave").first()).toHaveText(title);
  }
  const expected = ["Second topic", "First topic", ...original.toReversed()];
  await expect(rows(again, "Octave")).toHaveText(expected);
  await again.page.reload();
  await expect(rows(again, "Octave")).toHaveText(expected);
  await again.screenshot("new-discussions-first");
  await again.quit();
});

test("sidebar close keeps the next row steady and waits for focus to leave", async ({ lab }) => {
  const octave = await lab.open("close-place");
  const { page } = octave;
  const row = octave.row("Octave", "Agent diagnostics");
  const next = octave.row("Octave", "Passenger types");
  const list = page.locator(".projects");
  const undo = list.locator(".closed-row button");
  const close = async () => {
    await row.hover();
    await row.locator("..").locator(".session-more").click();
    await page.keyboard.press("c");
    await expect(undo).toBeFocused();
  };
  await next.click();
  const before = await next.boundingBox();
  const height = await list.evaluate(node => node.clientHeight);
  await close();
  await expect(next).toBeVisible();
  expect(await next.boundingBox()).toEqual(before);
  expect(await list.evaluate(node => node.clientHeight)).toBe(height);
  await octave.screenshot("single-closed");
  await page.mouse.move(600, 400);
  await next.focus();
  await page.waitForTimeout(5100);
  await expect(undo).toBeVisible();
  await octave.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as any)._invokeHandlers;
    const original = handlers.get("octave:command");
    handlers.set("octave:command", (event: unknown, input: { type: string }) => {
      if (input.type !== "discussion.reopen") return original(event, input);
      handlers.set("octave:command", original);
      return { status: "rejected" };
    });
  });
  await undo.click();
  await expect(list.getByRole("alert")).toHaveText("Could not reopen");
  await undo.click();
  await expect(row).toBeVisible();
  expect(await next.boundingBox()).toEqual(before);
  await close();
  await page.mouse.move(600, 400);
  await page.locator(".new-discussion").focus();
  await page.waitForTimeout(4200);
  await expect(undo).toBeVisible();
  await expect.poll(() => list.evaluate(node => node.querySelector(".closed-row")?.getAnimations().length), {
    intervals: [25], timeout: 3000,
  }).toBe(1);
  await expect(undo).toHaveCount(0);
  await octave.quit();
});

test("bulk close uses the adjusted range and keeps closed sessions in History", async ({ lab }) => {
  const octave = await lab.open("bulk");
  const { page } = octave;
  const diagnostics = octave.row("Octave", "Agent diagnostics");
  const linked = octave.row("Octave", "Passenger types");
  await diagnostics.click();
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("button", { name: "Create discussion" }).click();
  const created = octave.row("Octave", "New discussion");
  const close = page.locator(".close-selected");
  await created.click({ modifiers: ["ControlOrMeta"] });
  await linked.click({ modifiers: ["Shift"] });
  await expect(close).toHaveAccessibleName("Close 3 sessions");
  await expect(diagnostics).toHaveAttribute("aria-pressed", "true");
  await expect(octave.row("OES", "Passenger types")).toHaveAttribute("aria-pressed", "true");
  // The selection outline must fit even when the row also shows a status and menu.
  await expect.poll(() => linked.evaluate(row => row.getBoundingClientRect().right <= row.closest(".project-fold")!.getBoundingClientRect().right)).toBe(true);
  await octave.screenshot("bulk-range");
  await diagnostics.click({ modifiers: ["ControlOrMeta"] });
  await octave.screenshot("bulk-split");
  await page.keyboard.press("Escape");
  await expect(close).toHaveCount(0);
  await expect(page.locator('.discussion[aria-pressed="true"]')).toHaveCount(0);
  await octave.screenshot("bulk-cleared");
  for (const row of [created, diagnostics, linked, linked]) await row.click({ modifiers: ["ControlOrMeta"] });
  await expect(linked).toHaveAttribute("aria-pressed", "false");
  await expect(close).toHaveAccessibleName("Close 2 sessions");
  await octave.screenshot("bulk-adjusted");
  await close.click();
  const confirmation = page.getByRole("dialog", { name: "Close selected sessions" });
  await expect(confirmation.getByRole("heading")).toHaveText("Close 2 selected sessions?");
  await expect(confirmation.getByRole("checkbox")).toHaveCount(0);
  await octave.screenshot("bulk-no-children");
  await confirmation.getByRole("button", { name: "Close 2 sessions" }).click();
  await expect(rows(octave, "Octave")).toHaveText(["Passenger types"]);
  const undo = page.locator(".closed-row button");
  await expect(undo).toHaveCount(2);
  await expect(undo.first()).toBeFocused();
  await expect(page.locator(".close-notice")).toHaveCount(0);
  await octave.screenshot("bulk-closed");
  await menu(octave, "Octave menu", "History")();
  for (const title of ["New discussion", "Agent diagnostics"]) {
    await expect(page.getByRole("region", { name: "History", exact: true }).getByRole("button", { name: title })).toBeVisible();
  }
  await octave.screenshot("bulk-history");
  await octave.quit();
});

/** Real discussions, joined by implementations and runs that only the window sees. */
async function openFamilies(lab: Lab, families: { title: string; runner?: string; running?: boolean; asks?: boolean; children: { title: string; briefId?: string; experiment?: boolean; running?: boolean; merged?: boolean; runner?: string; asks?: boolean }[] }[]) {
  const octave = await lab.open("families");
  const { page } = octave;
  const discussions = families.flatMap(({ title, children, runner, running, asks }, parent) => [
    { id: `parent-${parent}`, title, briefId: undefined, parent: null, running: !!running, merged: false, experiment: undefined, runner, asks },
    ...children.map((child, index) => ({ id: `child-${parent}-${index}`, title: child.title, briefId: child.briefId, parent: `parent-${parent}`, running: !!child.running, merged: !!child.merged, experiment: child.experiment, runner: child.runner, asks: child.asks })),
  ]);
  await page.evaluate(async ({ discussions, projectId }) => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    for (const { id, title } of discussions) {
      await octave.createDiscussion(id, projectId);
      await octave.renameDiscussion(id, title);
    }
    for (const name of new Set(discussions.flatMap(({ runner }) => runner ?? []))) await octave.addRunner(name, name);
  }, { discussions, projectId: fixtureIds.octave });
  await octave.app.evaluate(({ ipcMain }, discussions) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      const answer = await original(event, input);
      if (!answer || (input.type !== "workspace.get" && input.type !== "discussion.get")) return answer;
      const approved = discussions.flatMap(({ id, parent, title, briefId }) => parent && briefId ? [{
        id: "revision-" + id, discussionId: parent, title, number: 1, markdown: title, decisions: [], evidence: [], approvedAt: "",
        artifacts: [{ kind: "outcome", id: briefId, label: title, revision: null }],
      }] : []);
      // As the core does, whole briefs for the discussions with details, and how far they are for all others.
      const hasDetails = (id: string) => !answer.details || answer.details.includes(id);
      const result = { ...answer, briefWork: { ...answer.briefWork, revisions: [...answer.briefWork.revisions, ...approved.filter(({ discussionId }) => hasDetails(discussionId))] } };
      if (input.type === "discussion.get") return result;
      const outlines = Object.fromEntries(Object.entries<any>(answer.outlines ?? {}).map(([discussionId, outline]) => {
        const own = approved.filter((revision) => revision.discussionId === discussionId);
        return [discussionId, {
          ...outline,
          ...(outline?.outcomes && { outcomes: outline.outcomes.map((outcome: { id: string; revisionIds: string[] }) => ({ ...outcome, revisionIds: [...outcome.revisionIds, ...own.filter(({ artifacts }) => artifacts[0]!.id === outcome.id).map(({ id }) => id)] })) }),
        }];
      }));
      // A logo beside the spinner leaves the least room, so the rows with runners have one.
      const hasRunners = discussions.some(({ runner }) => runner);
      const agent = { backendId: hasRunners ? "codex" : "sample", modelId: null, thinkingId: null };
      const children = discussions.filter(({ parent }) => parent);
      return {
        ...result,
        catalog: hasRunners ? { ...result.catalog, backends: [...result.catalog.backends, { ...result.catalog.backends[0], id: "codex", name: "Codex" }] } : result.catalog,
        // The name of a runner. Only live agents can start a session on one.
        discussions: result.discussions.map((discussion: { id: string }) => {
          const name = discussions.find(({ id }) => id === discussion.id)?.runner;
          return name ? { ...discussion, runnerId: result.runners.find((runner: { name: string }) => runner.name === name).id } : discussion;
        }),
        ...(answer.outlines && { outlines }),
        implementations: children.map(({ id, title, parent, merged, briefId, experiment }) => ({
          id: `work-${id}`, discussionId: id, planningDiscussionId: parent, repositoryId: "sample", repositoryName: "Sample",
          scope: briefId ? { type: "brief", revisionId: "revision-" + id, title, markdown: title } : { type: "goal", title, markdown: title, ...(experiment && { experiment: { question: "q-" + id, revision: 1, requirements: title, started: true, shares: [] } }) }, baseRef: "refs/heads/main", base: "base", targetRef: null, branch: null, agent,
          setupCommand: null, setup: { state: "none", exitCode: null, output: "" }, status: "started", issue: null, isDropped: false, completion: merged ? {
            operationId: `merge-${id}`, status: "merged", kind: "squash", targetRef: "refs/heads/main", source: "work", target: "base", result: "merged",
            mergedAt: "2026-01-01T00:00:00.000Z", issue: null, cleanup: { state: "removed", issue: null },
          } : null,
        })),
        requests: [...result.requests, ...discussions.filter(({ asks }) => asks).map(({ id }) => ({
          id: `ask-${id}`, runId: `run-${id}`, discussionId: id, title: "Run the tests", detail: "pnpm test", status: "pending",
        }))],
        runs: [...result.runs, ...discussions.filter(({ running }) => running).map(({ id }) => ({
          id: `run-${id}`, submissionId: `run-${id}`, discussionId: id, status: "streaming", agent, effectiveAgent: null, failure: null, usage: null,
        }))],
      };
    });
  }, discussions);
  await page.reload();
  const row = (title: string) => page.getByRole("region", { name: "Octave", exact: true }).locator(".discussion").filter({ has: page.getByText(title, { exact: true }) });
  await expect(row(families[0]!.title)).toBeVisible();
  const confirmation = page.getByRole("dialog", { name: "Close selected sessions" });
  const openTitles = () => page.evaluate(async () => {
    const { discussions } = await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace();
    return discussions.filter(({ closedAt }) => closedAt === null).map(({ title }) => title).sort();
  });
  return { octave, page, row, confirmation, openTitles };
}

test("a session on a runner shows it in the sidebar", async ({ lab }) => {
  const { octave, page, row } = await openFamilies(lab, [
    { title: "Storage folder on the server", runner: "build-vps", children: [
      { title: "Choose a disk for new sessions", runner: "build-vps", merged: true },
      { title: "Move the package caches", runner: "data-box", running: true },
    ] },
    { title: "Faster startup", children: [
      { title: "Load the history later", runner: "data-box", running: true },
      { title: "Measure the first paint" },
    ] },
    { title: "Nightly check report", runner: "build-vps", children: [] },
    { title: "Import old sessions", runner: "build-vps", running: true, asks: true, children: [] },
    { title: "Image pipeline", runner: "hetzner-falkenstein-02", children: [] },
    { title: "Review pane flicker", children: [{ title: "Hold the first frame", runner: "data-box", running: true, asks: true }] },
    { title: "Keyboard shortcuts", children: [] },
  ]);
  const sign = (title: string) => row(title).locator(".runner-sign");
  const name = (title: string) => sign(title).locator(".runner-name");
  const toggle = (title: string) => row(title).locator("..").locator(".session-toggle");
  const shot = (state: string) => page.screenshot({ path: `test-reports/screenshots/runner-sign-${state}.png`, clip: { x: 0, y: 0, width: 520, height: 640 }, animations: "disabled" });
  const own = {
    "Storage folder on the server": "build-vps", "Choose a disk for new sessions": "build-vps", "Move the package caches": "data-box",
    "Load the history later": "data-box", "Nightly check report": "build-vps", "Import old sessions": "build-vps", "Image pipeline": "hetzner-falkenstein-02",
    "Hold the first frame": "data-box",
  };
  const away = () => page.mouse.move(700, 300);
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  /** The status slides in and out of a folded row, which moves the sign. */
  async function fold(title: string) {
    await toggle(title).click();
    await row(title).evaluate((node: any) => Promise.all(node.getAnimations({ subtree: true }).filter((animation: any) => animation.transitionProperty).map((animation: any) => animation.finished.catch(() => undefined))));
  }
  /** Below its sign and ending with it, unless the window ends first. */
  async function expectBelow(title: string) {
    await expect(name(title)).toBeVisible();
    const [icon, text] = [await box(sign(title)), await box(name(title))];
    const gap = text.y - icon.y - icon.height;
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(20);
    expect(text.x).toBeGreaterThanOrEqual(0);
    if (text.x > 9) expectNear(text.x + text.width, icon.x + icon.width);
  }

  await test.step("working, idle and merged sessions on a runner have it, and nothing on this Mac does", async () => {
    for (const [title, runner] of Object.entries(own)) await expect(sign(title)).toHaveAccessibleName(`Runs on ${runner}`);
    for (const title of ["Faster startup", "Review pane flicker", "Measure the first paint", "Keyboard shortcuts"]) await expect(sign(title)).toHaveCount(0);
    await expect(page.locator(".projects .runner-sign")).toHaveCount(Object.keys(own).length);
    await expect(row("Choose a disk for new sessions").locator('[data-status="Merged"]')).toBeVisible();
    await expect(page.locator(".projects .runner-name:visible")).toHaveCount(0);
    await row("Keyboard shortcuts").click();
    await away();
    await shot("open");
    await row("Nightly check report").click();
    await away();
    await expect(sign("Nightly check report")).toBeVisible();
    await shot("selected");
  });

  await test.step("the name shows on hover", async () => {
    await sign("Image pipeline").hover();
    await expectBelow("Image pipeline");
    await expect(name("Image pipeline")).toHaveText("Runs on hetzner-falkenstein-02");
    await expect(page.locator(".projects .runner-name:visible")).toHaveCount(1);
    await shot("hover");
  });

  await test.step("a folded discussion on this Mac speaks for its implementations", async () => {
    await fold("Faster startup");
    await expect(sign("Faster startup")).toHaveAccessibleName("1 of 2 implementations on data-box");
    await sign("Faster startup").hover();
    await expectBelow("Faster startup");
    await shot("folded");
    await fold("Storage folder on the server");
    await expect(sign("Storage folder on the server")).toHaveAccessibleName("Runs on build-vps");
    await fold("Storage folder on the server");
    await expect(sign("Storage folder on the server")).toHaveAccessibleName("Runs on build-vps");
  });

  await test.step("the keyboard shows it as well", async () => {
    await away();
    await row("Image pipeline").focus();
    await page.keyboard.press("ArrowDown");
    await expect(row("Import old sessions")).toBeFocused();
    await expect(name("Import old sessions")).toBeVisible();
    await row("Faster startup").focus();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowDown");
    const names = [name("Faster startup"), row("Faster startup").locator(".agent-name")];
    for (const shown of names) await expect(shown).toBeVisible();
    const [runner, agent] = [await box(names[0]!), await box(names[1]!)];
    expect(runner.y + runner.height).toBeLessThan(agent.y);
    expect(runner.x).toBeGreaterThanOrEqual(8);
    await shot("keyboard");
  });

  await test.step("it stays on a disabled runner", async () => {
    await page.evaluate(async () => {
      const { octave } = globalThis as unknown as { octave: OctaveBridge };
      for (const { id } of (await octave.getWorkspace()).runners!) await octave.enableRunner(id, false);
    });
    await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).runners!.some(({ enabled }) => enabled))).toBe(false);
    await expect(sign("Nightly check report")).toHaveAccessibleName("Runs on build-vps");
    await page.reload();
    await expect(sign("Nightly check report")).toHaveAccessibleName("Runs on build-vps");
  });

  await test.step("the narrowest sidebar has room for it beside a terminal and a status", async () => {
    await page.evaluate((width) => (globalThis as unknown as { octave: OctaveBridge }).octave.saveSidebarWidth(width), sidebarWidths.min);
    await page.reload();
    await fold("Faster startup");
    await octave.app.evaluate(({ BrowserWindow }, { channel, discussionIds }) => {
      const spaces = discussionIds.map((discussionId) => ({ discussionId, repositoryId: "sample", repositoryName: "Sample", tabs: [
        { id: `tab-${discussionId}`, commandId: null, name: "Shell", command: null, status: "running", code: null, programs: ["node"], port: null, isEnding: false },
      ] }));
      BrowserWindow.getAllWindows()[0]!.webContents.send(channel, { type: "state", spaces });
    }, { channel: terminalChannels.event, discussionIds: ["child-0-0", "child-0-1", "child-1-0", "parent-3"] });
    const expectRoom = async (title: string, { hasTerminal = true, isAsking = false } = {}) => {
      const badge = row(title).locator("..").locator(".quick-badge");
      const parts = [row(title).locator(".title"), ...(hasTerminal ? [row(title).locator(".terminal-sign")] : []), sign(title), isAsking ? badge : row(title).locator("small")];
      for (const part of parts) await expect(part).toBeVisible();
      const boxes = await Promise.all(parts.map(box));
      for (const [index, next] of boxes.slice(1).entries()) expect(next.x, title).toBeGreaterThanOrEqual(boxes[index]!.x + boxes[index]!.width);
      expect(boxes[0]!.width, title).toBeGreaterThanOrEqual(28);
      const more = await box(row(title).locator("..").locator(".session-more"));
      if (!isAsking) expect(boxes.at(-1)!.x + boxes.at(-1)!.width, title).toBeLessThanOrEqual(more.x);
    };
    for (const title of ["Choose a disk for new sessions", "Move the package caches", "Faster startup"]) await expectRoom(title);
    await expectRoom("Import old sessions", { isAsking: true });
    await expectRoom("Hold the first frame", { hasTerminal: false, isAsking: true });
    await row("Hold the first frame").hover();
    await expectRoom("Hold the first frame", { hasTerminal: false, isAsking: true });
    await fold("Review pane flicker");
    await expectRoom("Review pane flicker", { hasTerminal: false });
    const question = row("Review pane flicker").locator("small");
    await expect(question).toHaveText("Question");
    expect(await question.evaluate((node: any) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(row("Choose a disk for new sessions").locator("small")).toHaveText("Merged");
    await away();
    await shot("narrow");
    // Longer than the sidebar has room for, so it moves into the window.
    await sign("Faster startup").hover();
    await expectBelow("Faster startup");
    await shot("narrow-hover");
  });
  await octave.quit();
});

test("the system prompt moves messages with it and reverses without scrolling", async ({ lab }) => {
  const octave = await lab.open("prompt-motion");
  const { page } = octave;
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await octave.row("OES", "Passenger types").click();
  const thread = page.getByTestId("thread");
  const toggle = thread.getByRole("button", { name: "System prompt" });
  await expect(thread.locator(".bubble").first()).toBeVisible();
  await thread.evaluate(node => { node.scrollTop = 0; });
  await octave.screenshot("prompt-closed");
  // In every frame, because the messages once jumped while the prompt opened, and a second click started from the wrong height (ebb7e90c).
  const motion = await toggle.evaluate(async (button: any) => {
    const panel = button.nextElementSibling;
    const message = button.closest(".thread").querySelector(".bubble");
    const height = () => panel.getBoundingClientRect().height;
    const top = message.getBoundingClientRect().top;
    const toggleAt = async (time: number) => {
      button.click();
      await Promise.resolve();
      for (const animation of panel.getAnimations()) {
        animation.pause();
        animation.currentTime = time;
      }
      return height();
    };
    const middle = await toggleAt(80);
    const reversed = await toggleAt(0);
    for (const animation of panel.getAnimations()) animation.finish();
    const closed = height();
    let drift = 0;
    const play = async () => {
      button.click();
      await Promise.resolve();
      do {
        await new Promise(resolve => (globalThis as any).requestAnimationFrame(resolve));
        drift = Math.max(drift, Math.abs(message.getBoundingClientRect().top - top - height()));
      } while (panel.getAnimations().length);
      return height();
    };
    const full = await play();
    const collapsed = await play();
    return { middle, reversed, closed, full, collapsed, drift };
  });
  expect(motion.middle).toBeGreaterThan(0);
  expect(motion.middle).toBeLessThan(motion.full);
  expect(Math.abs(motion.reversed - motion.middle)).toBeLessThan(2);
  expect(motion.closed).toBe(0);
  expect(motion.collapsed).toBe(0);
  expect(motion.drift).toBeLessThan(2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(await toggle.evaluate(node => node.nextElementSibling!.getAnimations().length)).toBe(0);
  await octave.screenshot("prompt-open");
});

test("bulk close floats over the list and clears without closing sessions", async ({ lab }) => {
  const families = Array.from({ length: 28 }, (_, index) => ({ title: `Topic ${index + 1}`, children: [] }));
  const { octave, page, row, openTitles } = await openFamilies(lab, families);
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1000, 594));
  const projects = page.locator(".projects");
  const sessions = projects.locator(".discussion:visible");
  const pill = page.locator(".selection-actions");
  const toggle = (topic: number) => row(`Topic ${topic}`).click({ modifiers: ["ControlOrMeta"] });
  const before = await openTitles();
  await toggle(27);
  await expect(pill).toHaveCount(0);
  const list = (await projects.boundingBox())!;
  const first = await sessions.first().boundingBox();
  await toggle(28);
  await expect(pill).toBeVisible();
  // The button once took room from the list and pushed the sessions down (bbc9fc53).
  expectNear(await projects.boundingBox(), list);
  expectNear(await sessions.first().boundingBox(), first);
  await toggle(28);
  await expect(pill).toHaveCount(0);
  await row("Topic 1").click({ modifiers: ["Shift"] });
  await expect(pill.locator(".close-selected")).toHaveAccessibleName("Close 28 sessions");
  const position = (await pill.boundingBox())!;
  expect(position.x).toBeGreaterThanOrEqual(list.x);
  expect(position.x + position.width).toBeLessThanOrEqual(list.x + list.width);
  for (const target of ["floating", "close-selected", "clear-selection"]) {
    if (target !== "floating") await pill.locator(`.${target}`).hover();
    expectNear(await pill.boundingBox(), position);
    await octave.screenshot(`bulk-${target}`);
  }
  await projects.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(sessions.last()).toBeInViewport({ ratio: 1 });
  expectNear(await pill.boundingBox(), position);
  await sessions.last().click({ modifiers: ["ControlOrMeta"] });
  await expect(sessions.last()).toHaveAttribute("aria-pressed", "true");
  const last = (await sessions.last().boundingBox())!;
  expect(last.y + last.height).toBeLessThan(position.y);
  await octave.screenshot("bulk-end");
  await pill.getByRole("button", { name: "Clear selection" }).click();
  await expect(pill).toHaveCount(0);
  await expect(projects.locator('[aria-pressed="true"]')).toHaveCount(0);
  expect(await openTitles()).toEqual(before);
  await octave.quit();
});

test("selecting sessions and clearing moves nothing in their rows", async ({ lab }) => {
  const { octave, page, row } = await openFamilies(lab, [
    { title: "Plan the search across every archived workspace", children: [
      { title: "Build the index for all of the archived sessions", merged: true },
      { title: "Rank the results", running: true },
    ] },
    { title: "Compare the exports", children: [{ title: "Export as a table", merged: true }] },
    { title: "Collect the shortcuts of the whole application", children: [] },
    { title: "Spelling", children: [] },
  ]);
  const [search, index, exports, shortcuts] = ["Plan the search across every archived workspace", "Build the index for all of the archived sessions", "Compare the exports", "Collect the shortcuts of the whole application"] as const;
  const list = page.getByRole("region", { name: "Octave", exact: true }).locator(".discussion-list");
  const pressed = list.locator('[aria-pressed="true"]');
  const select = (title: string, ...more: "Shift"[]) => row(title).click({ modifiers: more.length ? more : ["ControlOrMeta"] });
  // Titles once moved and were cut off earlier when their rows were selected (d01ef99c). This compares the text itself,
  // because generated content moves it inside a title that stays in place.
  const layout = () => list.evaluate((node: any) => Array.from(node.querySelectorAll(".session-row"), (item: any) => {
    const box = (target: any) => {
      if (!target) return null;
      const { x, y, width, height } = target.getBoundingClientRect();
      return [x, y, width, height];
    };
    const title = item.querySelector(".title");
    const text = node.ownerDocument.createRange();
    text.selectNodeContents(title);
    return {
      title: title.textContent, text: box(text), space: box(title), isCut: title.scrollWidth > title.clientWidth, content: title.scrollWidth,
      arrow: box(item.querySelector(".session-toggle")), icon: box(item.querySelector(".discussion > svg, .discussion-marker")), status: box(item.querySelector("small")),
    };
  }));
  const outline = (title: string) => row(title).locator("..").evaluate((node: any) => node.ownerDocument.defaultView.getComputedStyle(node, "::after").borderLeftWidth);
  const shot = async (name: string) => {
    await page.mouse.move(700, 300);
    await page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/selection-${name}.png`, animations: "disabled" });
  };

  // The width of the approved mockup.
  await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.saveSidebarWidth(289));
  await page.reload();
  await row(exports).click();
  await expect(row(exports)).toHaveAttribute("aria-current", "true");
  await expect(row(index).locator('small[data-status="Merged"]')).toBeVisible();
  const before = await layout();
  expect(before.find(({ title }) => title === index)).toMatchObject({ isCut: true });
  await shot("none");

  const clear = async () => {
    await page.keyboard.press("Escape");
    await expect(pressed).toHaveCount(0);
    expectNear(await layout(), before);
  };

  await test.step("one marked session differs from the current one", async () => {
    await select(shortcuts);
    await expect(pressed).toHaveCount(1);
    await expect(row(shortcuts)).toHaveAttribute("aria-pressed", "true");
    await expect(row(exports)).toHaveAttribute("aria-pressed", "false");
    expectNear(await layout(), before);
    expect(await outline(shortcuts)).not.toBe("0px");
    expect(await outline(exports)).toBe("0px");
    await shot("one");
    await clear();
  });

  await test.step("the current session can be the only marked one", async () => {
    await select(exports);
    await expect(row(exports)).toHaveAttribute("aria-pressed", "true");
    expect(await outline(exports)).not.toBe("0px");
    expectNear(await layout(), before);
    await shot("current");
    await clear();
  });

  await test.step("separated rows, then fewer of them", async () => {
    await select(index);
    await select(shortcuts);
    await expect(pressed).toHaveCount(2);
    expectNear(await layout(), before);
    await expect(row(index).locator('small[data-status="Merged"] svg')).toBeVisible();
    await shot("separated");
    await select(shortcuts);
    await expect(pressed).toHaveCount(1);
    expectNear(await layout(), before);
    await clear();
  });

  await test.step("adjacent rows of a range", async () => {
    await select(search);
    await select(shortcuts, "Shift");
    await expect(pressed).toHaveCount(6);
    expectNear(await layout(), before);
    await shot("adjacent");
    await clear();
  });
  await octave.quit();
});

test("the count of briefs stays beside the status at every width", async ({ lab }) => {
  const names = ["Sidebar navigation", "Editor shortcuts", "Activity history and search filters", "Project settings", "New ideas"];
  const [navigation, shortcuts, history, settings, ideas] = names as [string, string, string, string, string];
  // The newest is first in the sidebar.
  const order = [ideas, settings, history, shortcuts, navigation];
  const child = (title: string, briefId: string, state: object) => ({ title, briefId, ...state });
  const { octave, page, row } = await openFamilies(lab, [
    { title: ideas, children: [] },
    { title: settings, children: [child("General", "a", { merged: true }), child("Appearance", "b", { merged: true })] },
    { title: history, children: [child("Search", "a", { merged: true }), child("Filters", "b", { asks: true })] },
    { title: shortcuts, children: [] },
    { title: navigation, children: [child("Project list", "a", { merged: true }), child("Keyboard shortcuts", "b", { merged: true }), child("Active project", "c", { running: true })] },
  ]);
  const plans: Record<string, string[]> = { [navigation]: ["Project list", "Keyboard shortcuts", "Active project", "Row spacing"], [shortcuts]: ["Key bindings"], [history]: ["Search", "Filters", "History"], [settings]: ["General", "Appearance"] };
  for (const [parent, title] of order.entries()) {
    if (!plans[title]) continue;
    const outcomes = plans[title].map((name, index) => ({ id: "abcd"[index]!, title: name, document: name, requires: [], mockups: [] }));
    expect((await page.evaluate(([id, brief]) => (globalThis as unknown as { octave: OctaveBridge }).octave.saveBrief(id, brief), [`parent-${parent}`, { ...emptyBrief, plan: { branch: "main", outcomes } }] as const)).status).toBe("accepted");
  }
  const counts: Record<string, string> = { [navigation]: "2/4", [shortcuts]: "0/1", [history]: "1/3", [settings]: "2/2" };
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [340, 310, sidebarWidths.min]) {
    await page.evaluate(width => (globalThis as unknown as { octave: OctaveBridge }).octave.saveSidebarWidth(width), width);
    await page.reload();
    await expect(row(ideas)).toBeVisible();
    await page.mouse.move(700, 300);
    for (const isOpen of [true, false]) {
      for (const title of [navigation, history, settings]) {
        const toggle = row(title).locator("..").locator(".session-toggle");
        if ((await toggle.getAttribute("aria-expanded") === "true") !== isOpen) await toggle.click();
      }
      await expect(row(ideas).locator(".brief-count")).toHaveCount(0);
      for (const [title, text] of Object.entries(counts)) {
        const count = row(title).locator(".brief-count");
        await expect(count).toHaveText(text);
        await expect(count).toHaveAccessibleName(`${text.replace("/", " of ")} ${text.endsWith("/1") ? "brief" : "briefs"} done`);
        // All of it is inside of the row, right of the title and beside the status, which stays readable.
        expect(await row(title).evaluate((element: any) => {
          const box = (selector: string) => element.querySelector(selector)?.getBoundingClientRect();
          const [line, name, status, count] = [element.getBoundingClientRect(), box(".title"), box("small"), box(".brief-count")];
          const isOneLine = (other: any) => Math.abs(other.top + other.height / 2 - (count.top + count.height / 2)) < 3;
          return { inside: count.right <= line.right, apart: count.left >= (status?.width ? status.right : name.right), line: isOneLine(name) && (!status?.width || isOneLine(status)), title: name.width >= 26, fits: element.scrollWidth <= element.clientWidth };
        }), `${title} at ${width}`).toEqual({ inside: true, apart: true, line: true, title: true, fits: true });
      }
      await page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/progress-sidebar-${width}-${isOpen ? "open" : "folded"}.png`, animations: "disabled", scale: "css" });
    }
  }

  await test.step("the keys go through the rows as before", async () => {
    await row(navigation).press("ArrowDown");
    await expect(row(shortcuts)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await expect(row(history).locator("..").locator(".session-toggle")).toHaveAttribute("aria-expanded", "true");
  });

  await test.step("a count that nobody knows is a dash, and never a zero", async () => {
    await octave.app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get("octave:command");
      handlers.set("octave:command", async (event: unknown, input: { type: string }) => {
        const answer = await original(event, input);
        return input.type === "workspace.get" && answer?.outlines ? { ...answer, outlines: { ...answer.outlines, "parent-4": null } } : answer;
      });
    });
    await row(ideas).click();
    await page.reload();
    const count = row(navigation).locator(".brief-count");
    await expect(count).toHaveText("–");
    await expect(count).toHaveAccessibleName("Brief progress is not available");
    await expect(row(history).locator(".brief-count")).toHaveText("1/3");
    await page.locator(".sidebar").screenshot({ path: "test-reports/screenshots/progress-sidebar-dash.png", animations: "disabled", scale: "css" });
    // Opening it reads its briefs.
    await row(navigation).click();
    await expect(count).toHaveText("2/4");
  });
  await octave.quit();
});

test("sidebar shows a dependency chain before the first launch", async ({ lab }) => {
  const { page, row } = await openFamilies(lab, [{ title: "Plan reports", children: [] }]);
  const outcomes = ["Collect data", "Build report", "Check report"].map((title, index) => ({
    id: "step-" + index, title, document: title, requires: index ? ["step-" + (index - 1)] : [], mockups: [],
  }));
  const saved = await page.evaluate(async brief => (globalThis as unknown as { octave: OctaveBridge }).octave.saveBrief("parent-0", brief), { ...emptyBrief, plan: { branch: "main", outcomes } });
  expect(saved.status).toBe("accepted");
  await page.reload();
  await row("Plan reports").press("ArrowRight");
  const rows = page.locator(".sessions [data-tree] .draft-brief");
  await expect(rows.first()).toBeFocused();
  await expect(rows.locator(".title")).toHaveText(outcomes.map(item => item.title));
  const offsets = await rows.locator(".title").evaluateAll(items => items.map(item => item.getBoundingClientRect().left));
  expect(offsets[1]).toBeGreaterThan(offsets[0]!);
  expect(offsets[2]).toBeGreaterThan(offsets[1]!);
});

for (const shape of ["chain", "fork"]) {
  test(`sidebar dependencies align the ${shape} at both widths`, async ({ lab }) => {
    const { page, row } = await openFamilies(lab, [{ title: "Report templates", children: [
      { title: "Prepare templates", merged: true, briefId: "base" },
      { title: "Choose a template", running: true, briefId: "choose" },
    ] }]);
    const item = (id: string, title: string, ...requires: string[]) => ({ id, title, document: title, requires, mockups: [] });
    const outcomes = [item("base", "Prepare templates"), item("choose", "Choose a template", "base"), item("save", "Save the selection", "choose")];
    if (shape === "fork") outcomes.push(item("default", "Use the default", "base"));
    const saved = await page.evaluate(async brief => (globalThis as unknown as { octave: OctaveBridge }).octave.saveBrief("parent-0", brief), { ...emptyBrief, plan: { branch: "main", outcomes } });
    expect(saved.status).toBe("accepted");
    const rows = page.locator(".sessions [data-tree]");
    for (const width of [315, sidebarWidths.min]) {
      await page.evaluate(width => (globalThis as unknown as { octave: OctaveBridge }).octave.saveSidebarWidth(width), width);
      await page.reload();
      await expect(rows.locator(".title")).toHaveText(outcomes.map(item => item.title));
      await row("Choose a template").click();
      await page.mouse.move(0, 0);
      const positions = await rows.locator(".title").evaluateAll(items => items.map(item => item.getBoundingClientRect().left));
      expect(positions.map(x => x - positions[0]!)).toEqual(shape === "fork" ? [0, 19, 19, 19] : [0, 0, 0]);
      await expect(page.locator(".sessions [data-straight]")).toHaveCount(shape === "fork" ? 1 : 2);
      await expect(rows.nth(2).locator(".tree-line")).toHaveCount(shape === "fork" ? 1 : 0);
      await page.locator(".sessions:has([data-tree])").screenshot({ path: `test-reports/screenshots/${shape}-${width}.png`, animations: "disabled" });
    }
  });
}

test("sidebar dependencies follow pane order and trace only on keyboard focus", async ({ lab }) => {
  const titles = ["Create reusable templates", "Set up and run a report", "Include previous results", "Review the results", "Customize icons"];
  const { page, row } = await openFamilies(lab, [
    { title: "Report options", children: [
      { title: titles[0]!, merged: true, briefId: "base" },
      { title: titles[1]!, running: true, briefId: "run" },
    ] },
  ]);
  const outcome = (index: number, id: string, ...requires: string[]) => ({ id, title: titles[index]!, document: titles[index]!, requires, mockups: [] });
  const outcomes = [outcome(4, "icons"), outcome(0, "base"), outcome(1, "run", "base"), outcome(2, "past", "base"), outcome(3, "review", "past", "run")];
  const saved = await page.evaluate(async brief => (globalThis as unknown as { octave: OctaveBridge }).octave.saveBrief("parent-0", brief), { ...emptyBrief, plan: { branch: "main", outcomes } });
  expect(saved.status).toBe("accepted");
  const rows = page.locator(".sessions [data-tree]");
  const review = rows.nth(3).locator("button.draft-brief");
  for (const width of [340, sidebarWidths.min]) {
    await page.evaluate(width => (globalThis as unknown as { octave: OctaveBridge }).octave.saveSidebarWidth(width), width);
    await page.reload();
    await expect(rows.locator(".title")).toHaveText(titles);
    await expect(review.locator("b")).toHaveText("+1");
    await review.hover();
    expect(await review.locator(".title").evaluate(el => el.clientWidth)).toBeGreaterThan(30);
    await expect(page.locator("[data-required]")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await row("Report options").press("ArrowRight");
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await expect(review).toBeFocused();
    await expect(page.locator("[data-required] .title")).toHaveText(titles.slice(1, 3));
    await page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/tree-${width}.png`, animations: "disabled" });
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("[data-required]")).toHaveCount(0);
  }
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".session-toggle").first()).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowRight");
  await review.click();
  await expect(page.locator(".brief-pane")).toBeVisible();
  await row(titles[1]!).click();
  await expect(row(titles[1]!)).toHaveAttribute("aria-current", "true");
});

test("one rail connects an open discussion with everything below it", async ({ lab }) => {
  const [planning, build, rank, brief, single, only, last] = ["Plan the search", "Build the index", "Rank the results", "Filter by date", "Compare the exports", "Export as a table", "Spelling"] as const;
  const { octave, page, row } = await openFamilies(lab, [
    // The newest is first in the sidebar.
    { title: last, children: [] },
    { title: single, children: [{ title: only, running: true }] },
    { title: planning, children: [{ title: build, running: true }, { title: rank, merged: true }] },
  ]);
  const saved = await page.evaluate(async ([parent, child, title, empty]) => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    await octave.saveSidebarWidth(340);
    await octave.saveSessionNote(parent, "Check the old archive first");
    await octave.saveSessionNote(child, "Compare the size of the index");
    const outcome = { id: "filter", title, document: title, requires: [], mockups: [] };
    return octave.saveBrief(parent, { ...empty, plan: { branch: "main", outcomes: [outcome] } });
  }, ["parent-2", "child-2-0", brief, emptyBrief] as const);
  expect(saved.status).toBe("accepted");
  await page.reload();
  const draft = page.locator(".draft-brief", { hasText: brief });
  const toggle = (title: string) => row(title).locator("..").locator(".session-toggle");
  for (const title of [planning, single]) {
    if (await toggle(title).getAttribute("aria-expanded") === "false") await toggle(title).click();
    await expect(toggle(title)).toHaveAttribute("aria-expanded", "true");
  }
  await expect(draft).toBeVisible();
  await expect(page.locator(".sessions .note-preview")).toBeVisible();

  const box = async (item: Locator) => (await item.boundingBox())!;
  /** What is painted, because a tint can hide a line that is in place. True where the pixel has the gray of the rail. */
  const painted = async (points: { x: number; y: number }[]) => {
    const image = (await page.screenshot({ animations: "disabled" })).toString("base64");
    return page.evaluate(async ({ image, points }) => {
      const { createImageBitmap, OffscreenCanvas, innerWidth, Blob, atob } = globalThis as any;
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(image), (letter: string) => letter.charCodeAt(0))]));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const scale = bitmap.width / innerWidth;
      return points.map(({ x, y }) => {
        const pixel = context.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data;
        return [0xc5, 0xc8, 0xdc].every((value, index) => Math.abs(pixel[index] - value) < 5);
      });
    }, { image, points });
  };
  /** The rail of a group from its first to its last row. `outlined` rows have an outline, which lies over the rail at their edges. */
  const expectRail = async (parent: string, rows: Locator[], outlined: Locator[] = []) => {
    const head = await box(row(parent).locator(".."));
    const boxes = (await Promise.all(rows.map(item => box(item.locator(".."))))).sort((one, other) => one.y - other.y);
    const edges = (await Promise.all(outlined.map(item => box(item.locator(".."))))).flatMap(({ y, height }) => [y, y + height]);
    const x = head.x + 19.25, start = head.y + head.height, end = boxes.at(-1)!.y + 10;
    expect(boxes[0]!.y).toBe(start);
    const along = (from: number, to: number) => Array.from({ length: Math.floor(to - from) }, (_, index) => ({ x, y: from + index + 0.25 }))
      .filter(({ y }) => !edges.some(edge => Math.abs(edge - y) <= 3));
    const line = along(start, end);
    expect((await painted(line)).map((isGray, index) => isGray ? "" : `gap at ${line[index]!.y - start}`).filter(Boolean)).toEqual([]);
    // Not in the row of the discussion, not around the last corner, and not below it.
    expect(await painted([...along(start - 8, start), ...along(end + 7, end + 31)])).not.toContain(true);
    expect(await painted(boxes.map(({ x, y }) => ({ x: x + 28, y: y + 18.25 })))).not.toContain(false);
  };
  const shot = (name: string) => page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/rail-${name}.png`, animations: "disabled" });
  const away = () => page.mouse.move(700, 500);
  const rows = [row(build), row(rank), draft];

  await test.step("without a gap, past notes, and also to an only row", async () => {
    await row(last).click();
    await away();
    await shot("rest");
    await expectRail(planning, rows);
    await expectRail(single, [row(only)]);
    for (const item of rows) expect((await box(item)).height).toBe(35);
    expect((await box(row(single))).y - (await box(draft)).y).toBe(35 + 6);
  });

  await test.step("the same over rows that are hovered, open or focused", async () => {
    for (const item of rows) {
      await item.hover();
      await expectRail(planning, rows);
    }
    for (const [name, item] of [["session", row(build)], ["merged", row(rank)], ["brief", draft]] as const) {
      await item.click();
      await expect(item).toHaveAttribute(item === draft ? "aria-pressed" : "aria-current", "true");
      await away();
      await expectRail(planning, rows);
      await shot(`open-${name}`);
    }
    await row(build).focus();
    await page.keyboard.press("ArrowDown");
    await expect(draft).toBeFocused();
    await expectRail(planning, rows, [draft]);
    await shot("focus");
  });

  await test.step("below the outline of selected sessions", async () => {
    await row(build).click({ modifiers: ["ControlOrMeta"] });
    await row(rank).click({ modifiers: ["ControlOrMeta"] });
    await away();
    await expectRail(planning, rows, [row(build), row(rank)]);
    // The outline is whole where the rail meets it.
    const { x, y } = await box(row(rank).locator(".."));
    expect(await painted([{ x: x + 19.25, y: y + 0.75 }])).toEqual([false]);
    await shot("selected");
    await page.keyboard.press("Escape");
  });

  await test.step("folding leaves nothing behind", async () => {
    await toggle(planning).click();
    await away();
    const group = page.locator(".sessions").first();
    await expect.poll(async () => (await box(group)).height).toBe(0);
    await expect(group).toHaveCSS("opacity", "0");
    const { x, y } = await box(group);
    expect(await painted(Array.from({ length: 16 }, (_, index) => ({ x: x + 19.25, y: y - 8 + index })))).not.toContain(true);
    await shot("folded");
    await toggle(planning).click();
    await expect.poll(async () => (await box(row(single))).y - (await box(draft)).y).toBe(35 + 6);
    await expectRail(planning, rows);
  });
  await octave.quit();
});

test("a closed session keeps its icon and its branch until it disappears", async ({ lab }) => {
  const [parent, base, first, middle, inner, innerLast, last, only, detached] = ["Report templates", "Prepare templates", "Choose a template", "Save the selection", "Name a template", "Share a template", "Use the default", "Check the default", "Preview a template"] as const;
  const [plain, trial, goal, single] = ["Compare the exports", "Measure both formats", "Export as a table", "Keyboard shortcuts"] as const;
  const briefs: [id: string, title: string, ...requires: string[]][] = [
    ["base", base], ["first", first, "base"], ["middle", middle, "base"], ["inner", inner, "middle"], ["inner-last", innerLast, "middle"],
    ["last", last, "base"], ["only", only, "last"], ["detached", detached, "first"],
  ];
  const { octave, page, row, confirmation } = await openFamilies(lab, [
    { title: "Spelling", children: [] },
    { title: single, children: [] },
    { title: plain, children: [{ title: trial, experiment: true }, { title: goal }] },
    { title: parent, children: briefs.map(([briefId, title]) => ({ briefId, title })) },
  ]);
  const saved = await page.evaluate(async brief => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    await octave.saveSidebarWidth(311);
    return octave.saveBrief("parent-3", brief);
  }, { ...emptyBrief, plan: { branch: "main", outcomes: briefs.map(([id, title, ...requires]) => ({ id, title, document: title, requires, mockups: [] })) } });
  expect(saved.status).toBe("accepted");
  // Nothing scrolls, so every place can be compared.
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1180, 1300));
  await page.reload();
  await row("Spelling").click();
  await expect(page.locator(".sessions [data-tree] .title")).toHaveText(briefs.map(([, title]) => title));
  await expect(page.locator(".sessions [data-detached]")).toHaveCount(1);
  await expect(page.locator(".sessions [data-straight]")).toHaveCount(1);

  const closed = page.locator(".closed-row");
  const undo = closed.getByRole("button", { name: "Undo" });
  const list = page.locator(".discussion-list").filter({ has: page.getByText(parent, { exact: true }) });
  /** Without a tint or an outline. The pointer stays in the list, so that a closed row stays as well. */
  const rest = async () => {
    await page.locator(".project-link", { hasText: "Octave" }).hover();
    await page.evaluate(() => (globalThis as any).document.activeElement?.blur());
  };
  /** Only the lines, as they are painted. */
  const lines = () => list.screenshot({ animations: "disabled", style: ":is(.discussion, .closed-row) > *, .session-more { visibility: hidden !important; }" });
  const expectLines = async (before: Buffer, state: string) => expect((await lines()).equals(before), `the lines ${state}`).toBe(true);
  const shot = (name: string) => page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/closed-branch-${name}.png`, animations: "disabled" });
  const look = (item: Locator) => item.evaluate((node: any) => {
    const { getComputedStyle } = node.ownerDocument.defaultView;
    const title = node.querySelector(".title"), icon = [...node.querySelectorAll(":scope > svg, :scope > .discussion-marker svg")].find((svg: any) => svg.getBoundingClientRect().width > 0);
    const box = icon?.getBoundingClientRect();
    return {
      place: { title: title.getBoundingClientRect().left, icon: box && [box.x, box.y, box.width], shape: icon?.innerHTML },
      icon: icon && getComputedStyle(icon).color, title: getComputedStyle(title).color,
    };
  });
  const close = async (title: string) => {
    await row(title).hover();
    await row(title).locator("..").locator(":scope > .session-more").click();
    await page.keyboard.press("c");
    await expect(undo).toBeFocused();
    await rest();
  };

  await rest();
  const before = await lines();
  await shot("before");
  for (const [name, title] of Object.entries({ first, middle, inner, innerLast, last, only, detached, base, trial, goal, single })) {
    await test.step(`${name} row`, async () => {
      const open = await look(row(title));
      await close(title);
      await expect(closed.getByRole("status")).toHaveText("Closed");
      const now = await look(closed);
      expect(now.place).toEqual(open.place);
      expect(now.place.icon).toBeDefined();
      expect(now.icon).toBe(now.title);
      expect(now.icon).not.toBe(open.icon);
      await expectLines(before, "while closed");
      await shot(name);
      await undo.click();
      await expect(closed).toHaveCount(0);
      await expect(row(title)).toBeFocused();
      await rest();
      expect(await look(row(title))).toEqual(open);
      await expectLines(before, "after Undo");
    });
  }
  await shot("reopened");

  await test.step("a discussion with sessions has an arrow and no icon", async () => {
    const open = await look(row(plain));
    expect(open.place.icon).toBeUndefined();
    await row(plain).click({ modifiers: ["ControlOrMeta"] });
    await page.locator(".close-selected").click();
    await confirmation.getByRole("button", { name: "Close 3 sessions" }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(closed).toHaveCount(3);
    await rest();
    expect((await look(closed.first())).place).toEqual(open.place);
    await expectLines(before, "of a closed group");
    await shot("group");
    await undo.first().click();
    await expect(closed).toHaveCount(0);
    await rest();
    await expectLines(before, "of a reopened group");
  });

  await test.step("a failed reopen keeps the branch and the button", async () => {
    await close(middle);
    await octave.app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get("octave:command");
      handlers.set("octave:command", (event: unknown, input: { type: string }) => {
        if (input.type !== "discussion.reopen") return original(event, input);
        handlers.set("octave:command", original);
        return { status: "rejected" };
      });
    });
    await undo.click();
    await expect(closed.getByRole("alert")).toHaveText("Could not reopen");
    await rest();
    await expectLines(before, "after a failed reopen");
    await shot("failed");
    await undo.click();
    await expect(row(middle)).toBeVisible();
    await rest();
    await expectLines(before, "after the second try");
  });

  await test.step("the lines join once closed rows are gone", async () => {
    for (const title of [middle, last, goal]) {
      await close(title);
      await page.mouse.move(700, 400);
      await expect(closed).toHaveCount(0, { timeout: 15_000 });
      await rest();
      const joined = await lines();
      await shot(`gone-${title === middle ? "middle" : title === last ? "last" : "rail"}`);
      await page.reload();
      await expect(row(first)).toBeVisible();
      await rest();
      await expectLines(joined, "after a reload");
    }
  });
  await octave.quit();
});

/** Follows every line of a group to both ends. Returns the ends that meet neither a marker nor the row of the discussion. */
const looseEnds = (group: Locator) => group.evaluate((node: any) => {
  const { getComputedStyle } = node.ownerDocument.defaultView;
  const head = node.previousElementSibling.getBoundingClientRect();
  const strokes: { x: number; top: number; bottom: number; branch?: number }[] = [];
  const markers: { left: number; middle: number; top: number; bottom: number }[] = [];
  for (const item of node.querySelectorAll("li")) {
    const row = item.querySelector(":scope > :is(.discussion, .draft-brief, .closed-row)");
    const box = row.getBoundingClientRect(), icon = row.querySelector(":scope > svg")?.getBoundingClientRect();
    if (icon) markers.push({ left: icon.left, middle: icon.left + icon.width / 2, top: icon.top, bottom: icon.bottom });
    for (const line of item.querySelectorAll(":scope > :is(.tree-line, .session-rail)")) {
      const { left, width, top, bottom } = line.getBoundingClientRect();
      strokes.push({ x: left + width / 2, top, bottom });
    }
    const curve = getComputedStyle(row, "::before");
    if (curve.display === "none" || curve.content === "none") continue;
    const left = box.left + parseFloat(curve.left), top = box.top + parseFloat(curve.top), border = parseFloat(curve.borderLeftWidth);
    const branch = parseFloat(curve.borderBottomWidth) ? left + parseFloat(curve.width) : undefined;
    strokes.push({ x: left + (border || parseFloat(curve.width)) / 2, top, bottom: top + parseFloat(curve.height), ...(branch !== undefined && { branch }) });
  }
  const loose: string[] = [];
  const near = (one: number, other: number, by = 1) => Math.abs(one - other) <= by;
  const joins = (x: number, y: number, own: object) => strokes.some(line => line !== own && near(line.x, x) && line.top - 1 <= y && line.bottom + 1 >= y);
  for (const line of strokes) {
    const name = `${line.x - head.left}, ${line.top - head.bottom} to ${line.bottom - head.bottom}`;
    // A marker is drawn with a little room around it.
    const above = near(line.top, head.bottom) || joins(line.x, line.top, line) || markers.some(({ middle, bottom }) => near(middle, line.x) && near(bottom, line.top, 4));
    const below = line.branch !== undefined
      ? markers.some(({ left, top, bottom }) => near(left, line.branch!, 4) && top < line.bottom && bottom > line.bottom)
      : joins(line.x, line.bottom, line) || markers.some(({ middle, top }) => near(middle, line.x) && near(top, line.bottom, 4));
    if (!above) loose.push(`top of ${name}`);
    if (!below) loose.push(`bottom of ${name}`);
  }
  return { loose, markers: markers.length, branches: strokes.filter(({ branch }) => branch !== undefined).length };
});

test("closing several sessions in a row keeps their tree together", async ({ lab }) => {
  const parent = "Report options";
  const chain = ["Create and reuse report templates", "Set up, run and follow up on reports", "Ideas from earlier and current reports", "Fix report recovery, limits and scheduling", "Keep long report template conversations"] as const;
  const sibling = "Resolve conflicts with main";
  const { octave, page, row, openTitles } = await openFamilies(lab, [
    { title: "Spelling", children: [] },
    { title: "Keyboard shortcuts", children: [] },
    { title: parent, children: [...chain.map((title, index) => ({ title, briefId: `step-${index}`, merged: true })), { title: sibling, running: true }] },
  ]);
  const setWidth = (width: number) => page.evaluate(width => (globalThis as unknown as { octave: OctaveBridge }).octave.saveSidebarWidth(width), width);
  const saved = await page.evaluate(async brief => (globalThis as unknown as { octave: OctaveBridge }).octave.saveBrief("parent-2", brief), {
    ...emptyBrief, plan: { branch: "main", outcomes: chain.map((title, index) => ({ id: `step-${index}`, title, document: title, requires: index ? [`step-${index - 1}`] : [], mockups: [] })) },
  });
  expect(saved.status).toBe("accepted");
  await setWidth(415);
  await page.reload();
  await row("Spelling").click();
  const group = page.locator(".sessions:has([data-tree])");
  const titles = group.locator(".title");
  const closed = page.locator(".closed-row");
  const closedRow = (title: string) => closed.filter({ has: page.getByText(title, { exact: true }) });
  const undo = (title: string) => closedRow(title).getByRole("button", { name: "Undo" });
  const shot = (name: string) => page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/closing-several-${name}.png`, animations: "disabled" });
  const rest = async () => {
    await page.locator(".project-link", { hasText: "Octave" }).hover();
    await page.evaluate(() => (globalThis as any).document.activeElement?.blur());
  };
  const leave = () => page.mouse.move(700, 400);
  /** `branches` are the rows that the line of the discussion leads to. The others hang below the row before them. */
  const expectTree = async (rows: readonly string[], branches: number) => {
    await expect(titles).toHaveText([...rows]);
    await expect.poll(() => looseEnds(group)).toEqual({ loose: [], markers: rows.length, branches });
  };
  const close = async (title: string) => {
    await row(title).hover();
    await row(title).locator("..").locator(":scope > .session-more").click();
    await page.keyboard.press("c");
    await expect(undo(title)).toBeFocused();
  };
  const all = [...chain, sibling];

  await rest();
  await expectTree(all, 2);
  await shot("open");

  await test.step("five closed rows before an active one", async () => {
    for (const title of chain) {
      await close(title);
      await expectTree(all, 2);
    }
    await expect(closed.getByRole("status")).toHaveText(chain.map(() => "Closed"));
    await rest();
    await shot("closed");
    await row(sibling).click();
    await rest();
    await expectTree(all, 2);
    await shot("closed-implementation-open");
  });

  await test.step("closed discussions beside them have no lines", async () => {
    const discussions = ["Keyboard shortcuts", "Spelling"];
    for (const title of discussions) await close(title);
    await rest();
    await expectTree(all, 2);
    for (const title of discussions) expect(await closedRow(title).evaluate((node: any) => node.ownerDocument.defaultView.getComputedStyle(node, "::before").content)).toBe("none");
    await shot("discussions");
    for (const title of discussions) {
      await undo(title).click();
      await expect(row(title)).toBeFocused();
    }
    await expect(closed).toHaveCount(chain.length);
  });

  await test.step("Undo in the middle reopens only that session", async () => {
    await undo(chain[2]).click();
    await expect(row(chain[2])).toBeFocused();
    await expect(closed).toHaveCount(4);
    expect(await openTitles()).toEqual(expect.arrayContaining([chain[2], sibling]));
    for (const title of chain.filter(title => title !== chain[2])) expect(await openTitles()).not.toContain(title);
    await rest();
    await expectTree(all, 2);
    await shot("undone");
  });

  await test.step("a failed reopen can be read and tried again in a narrow sidebar", async () => {
    await octave.app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get("octave:command");
      handlers.set("octave:command", (event: unknown, input: { type: string }) => {
        if (input.type !== "discussion.reopen") return original(event, input);
        handlers.set("octave:command", original);
        return { status: "rejected" };
      });
    });
    await undo(chain[1]).click();
    const failed = closedRow(chain[1]);
    await expect(failed.getByRole("alert")).toHaveText("Could not reopen");
    await rest();
    await shot("failed");
    const divider = (await page.getByRole("separator", { name: "Resize sidebar" }).boundingBox())!;
    await page.mouse.move(divider.x + divider.width / 2, 400);
    await page.mouse.down();
    await page.mouse.move(100, 400, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await page.locator(".sidebar").boundingBox())!.width).toBe(sidebarWidths.min);
    await rest();
    await shot("failed-narrow");
    const edge = (await failed.boundingBox())!;
    for (const part of [failed.getByRole("alert"), undo(chain[1])]) {
      const { x, width } = (await part.boundingBox())!;
      expect(x).toBeGreaterThanOrEqual(edge.x);
      expect(x + width).toBeLessThanOrEqual(edge.x + edge.width);
    }
    await expectTree(all, 2);
    await undo(chain[1]).click();
    await expect(row(chain[1])).toBeVisible();
    await rest();
    await expectTree(all, 2);
  });

  await test.step("the tree closes up when the rows are gone, also after the last one", async () => {
    await leave();
    await expect(closed).toHaveCount(0, { timeout: 15_000 });
    await expectTree([chain[1], chain[2], sibling], 2);
    await shot("gone-narrow");
    await close(chain[1]);
    await expectTree([chain[1], chain[2], sibling], 2);
    await leave();
    await page.getByRole("button", { name: "New discussion", exact: true }).focus();
    await expect(closed).toHaveCount(0, { timeout: 15_000 });
    await expectTree([chain[2], sibling], 2);
    await shot("first-gone");

    // Merged work alone folds the group, as without a closed row.
    await close(sibling);
    await expectTree([chain[2], sibling], 2);
    await shot("last-closed");
    await leave();
    await page.getByRole("button", { name: "New discussion", exact: true }).focus();
    await expect(closed).toHaveCount(0, { timeout: 15_000 });
    await row(parent).press("ArrowRight");
    await expect(row(chain[2])).toBeFocused();
    await expectTree([chain[2]], 1);
    await shot("last-gone");
    await close(chain[2]);
    await expectTree([chain[2]], 1);
    await leave();
    await page.getByRole("button", { name: "New discussion", exact: true }).focus();
    await expect(closed).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator(".sessions")).toHaveCount(0);
    await expect(row(parent).locator(".discussion-marker")).toBeVisible();
  });
  await octave.quit();
});

test("closed rows keep their state and Undo in reach at the minimum width", async ({ lab }) => {
  // A fork at every level, so each one goes a step to the right.
  const briefs: [id: string, title: string, ...requires: string[]][] = [["root", "Prepare templates"]];
  for (let level = 1; level <= 4; level++) {
    const parent = level === 1 ? "root" : `deep-${level - 1}`;
    briefs.push([`side-${level}`, `Check step ${level}`, parent], [`deep-${level}`, `Build step ${level}`, parent]);
  }
  const { octave, page, row } = await openFamilies(lab, [
    { title: "Compare the exports", children: [{ title: "Measure both formats" }, { title: "Export as a table" }] },
    { title: "Keyboard shortcuts", children: [] },
    { title: "Report options", children: briefs.map(([briefId, title]) => ({ briefId, title })) },
  ]);
  const saved = await page.evaluate(async ([brief, width]) => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    await octave.saveSidebarWidth(width);
    return octave.saveBrief("parent-2", brief);
  }, [{ ...emptyBrief, plan: { branch: "main", outcomes: briefs.map(([id, title, ...requires]) => ({ id, title, document: title, requires, mockups: [] })) } }, sidebarWidths.min] as const);
  expect(saved.status).toBe("accepted");
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1180, 1100));
  await octave.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as any)._invokeHandlers;
    const original = handlers.get("octave:command");
    handlers.set("octave:command", (event: unknown, input: { type: string }) => input.type === "discussion.reopen" ? { status: "rejected" } : original(event, input));
  });
  await page.reload();
  await expect(page.locator(".sessions [data-tree] .title")).toHaveText(briefs.map(([, title]) => title));
  const closed = page.locator(".closed-row");
  const shot = (name: string) => page.locator(".sidebar").screenshot({ path: `test-reports/screenshots/closed-narrow-${name}.png`, animations: "disabled" });
  const targets = ["Prepare templates", "Build step 2", "Build step 4", "Measure both formats", "Keyboard shortcuts"];
  for (const title of targets) {
    await row(title).hover();
    await row(title).locator("..").locator(":scope > .session-more").click();
    await page.keyboard.press("c");
    await expect(closed.filter({ hasText: title }).getByRole("button", { name: "Undo" })).toBeFocused();
  }
  const expectReach = async () => {
    for (const title of targets) {
      const item = closed.filter({ hasText: title });
      const undo = item.getByRole("button", { name: "Undo" });
      const [edge, button, state] = await Promise.all([item, undo, item.locator("span[role]")].map(async part => (await part.boundingBox())!));
      expect(edge!.height).toBe(35);
      for (const part of [button!, state!]) {
        expect(part.x, title).toBeGreaterThanOrEqual(edge!.x);
        expect(part.x + part.width, title).toBeLessThanOrEqual(edge!.x + edge!.width);
      }
      const isApart = state!.x + state!.width <= button!.x || state!.y >= button!.y + button!.height;
      expect(isApart, `${title}: the state beside or below Undo`).toBe(true);
    }
  };
  await shot("closed");
  await expectReach();
  for (const title of targets) await closed.filter({ hasText: title }).getByRole("button", { name: "Undo" }).click();
  await expect(closed.getByRole("alert")).toHaveText(targets.map(() => "Could not reopen"));
  await shot("failed");
  await expectReach();
  for (const group of await page.locator(".sessions:has(li)").all()) expect((await looseEnds(group)).loose).toEqual([]);
  await octave.quit();
});

test("N and C in the menu of a session act on that session, only while the menu has focus", async ({ lab }) => {
  const { octave, page, row, openTitles } = await openFamilies(lab, [
    { title: "Plan the search", children: [{ title: "Build the index" }, { title: "Rank the results", running: true }] },
    { title: "Compare the exports", children: [] },
  ]);
  const session = (title: string) => row(title).locator("..");
  const menu = page.locator(".session-row .menu:popover-open");
  const item = (name: string) => menu.getByRole("button", { name, exact: true });
  const editor = page.getByRole("dialog", { name: "Session note" });
  const field = editor.getByRole("textbox");
  const confirmation = page.getByRole("dialog", { name: "Close discussion" });
  async function openMenu(title: string) {
    await row(title).hover();
    await session(title).locator(":scope > .session-more").click();
    await expect(menu.getByRole("button").first()).toBeFocused();
  }
  const before = await openTitles();
  await octave.row("Octave", "Agent diagnostics").click();

  await test.step("N adds and edits the note of another session than the selected one", async () => {
    await openMenu("Compare the exports");
    await expect(item("Add note")).toHaveText("Add note N");
    await expect(item("Close")).toHaveText("Close C");
    await octave.screenshot("session-menu-add");
    await page.keyboard.press("n");
    await expect(menu).toHaveCount(0);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await page.keyboard.type("nice cache");
    await expect(field).toHaveValue("nice cache");
    await editor.getByRole("button", { name: "Save" }).click();
    await expect(session("Compare the exports").locator(".note-preview")).toHaveText("nice cache");
    await expect(page.locator(".note-preview")).toHaveCount(1);
    await openMenu("Compare the exports");
    await expect(item("Edit note")).toHaveText("Edit note N");
    await octave.screenshot("session-menu-edit");
    await page.keyboard.press("n");
    await expect(field).toHaveValue("nice cache");
    await octave.screenshot("session-menu-editor");
    await editor.getByRole("button", { name: "Cancel" }).click();
  });

  await test.step("nothing happens without focus in the menu", async () => {
    await octave.message.fill("");
    await page.keyboard.type("nc");
    await expect(octave.message).toHaveValue("nc");
    // A menu can stay open while the focus is elsewhere.
    await openMenu("Compare the exports");
    await octave.message.focus();
    await page.keyboard.type("nc");
    await expect(octave.message).toHaveValue("ncnc");
    await page.getByRole("button", { name: "Settings", exact: true }).focus();
    await page.keyboard.press("n");
    await page.keyboard.press("c");
    await expect(menu).toHaveCount(1);
    await expect(editor).toHaveCount(0);
    expect(await openTitles()).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  });

  await test.step("C respects a running session and the confirmation", async () => {
    await openMenu("Rank the results");
    await expect(item("Close")).toBeDisabled();
    await octave.screenshot("session-menu-running");
    await page.keyboard.press("c");
    await expect(menu).toHaveCount(1);
    await page.keyboard.press("Escape");
    await openMenu("Plan the search");
    await page.keyboard.press("c");
    await expect(confirmation).toContainText("Plan the search");
    await expect(confirmation.getByRole("checkbox", { name: /Rank the results/ })).toBeDisabled();
    await expect(confirmation.locator("footer .primary")).toHaveAttribute("aria-keyshortcuts", /\+Enter$/);
    await octave.screenshot("session-menu-confirmation");
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(confirmation).toHaveCount(0);
    expect(await openTitles()).toEqual(before);
  });

  await openMenu("Compare the exports");
  // From the other item too.
  await page.keyboard.press("Tab");
  await expect(item("Close")).toBeFocused();
  await page.keyboard.press("c");
  await expect(row("Compare the exports")).toHaveCount(0);
  await expect(confirmation).toHaveCount(0);
  expect(await openTitles()).toEqual(before.filter(title => title !== "Compare the exports"));
  await expect(octave.row("Octave", "Agent diagnostics")).toHaveAttribute("aria-current", "true");
  await octave.quit();
});

test("C asks to close the selected sessions, and only the confirmation closes them", async ({ lab }) => {
  const { octave, page, row, confirmation, openTitles } = await openFamilies(lab, [
    { title: "Plan the search", children: [{ title: "Build the index" }, { title: "Rank the results", running: true }] },
    { title: "Compare the exports", children: [] },
    { title: "Rename the settings", children: [] },
  ]);
  const close = page.locator(".close-selected");
  const clear = page.getByRole("button", { name: "Clear selection" });
  const pressed = page.locator('.discussion[aria-pressed="true"]');
  const shown = octave.row("Octave", "Agent diagnostics");
  const toggle = (title: string) => row(title).click({ modifiers: ["ControlOrMeta"] });
  const shot = (name: string) => page.screenshot({ path: `test-reports/screenshots/close-key-${name}.png`, animations: "disabled" });
  const hold = async () => {
    for (let count = 0; count < 4; count += 1) await page.keyboard.down("c");
    await page.keyboard.up("c");
  };
  const before = await openTitles();
  await shown.click();

  await test.step("one selected session has no group action", async () => {
    await toggle("Compare the exports");
    await page.keyboard.press("c");
    await expect(close).toHaveCount(0);
    await expect(page.locator("dialog")).toHaveCount(0);
  });

  await test.step("the button shows the key, also in the narrowest sidebar", async () => {
    await toggle("Rename the settings");
    await expect(close).toHaveAccessibleName("Close 2 sessions");
    await expect(close).toHaveAttribute("aria-keyshortcuts", "C");
    await expect(close.locator("kbd")).toHaveText("C");
    await page.mouse.move(700, 300);
    await shot("button");
    await toggle("Plan the search");
    await expect(close).toHaveAccessibleName("Close 5 sessions");
    const divider = page.getByRole("separator", { name: "Resize sidebar" });
    for (let count = 0; count < 3; count += 1) await divider.press("ArrowLeft");
    await expect(divider).toHaveAttribute("aria-valuenow", "200");
    const list = (await page.locator(".project-list").boundingBox())!;
    // Three digits are the widest that a person is likely to select.
    await close.locator("span").first().evaluate(node => { node.childNodes[1]!.nodeValue = "150"; });
    for (const part of [close.locator("span").first(), close.locator("kbd"), clear]) {
      const box = (await part.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(list.x);
      expect(box.x + box.width).toBeLessThanOrEqual(list.x + list.width);
    }
    await shot("narrow-150");
    await close.locator("span").first().evaluate(node => { node.childNodes[1]!.nodeValue = "5"; });
    await shot("narrow");
    for (let count = 0; count < 3; count += 1) await divider.press("ArrowRight");
    await toggle("Plan the search");
    await expect(close).toHaveAccessibleName("Close 2 sessions");
  });

  await test.step("typing, copying and the menu of a session keep their C", async () => {
    await octave.message.fill("");
    await page.keyboard.type("cc");
    await expect(octave.message).toHaveValue("cc");
    await octave.message.fill("");
    await row("Compare the exports").focus();
    await page.keyboard.press("ControlOrMeta+c");
    await page.keyboard.press("Shift+c");
    await expect(page.locator("dialog")).toHaveCount(0);
    await row("Plan the search").hover();
    await row("Plan the search").locator("..").locator(":scope > .session-more").click();
    await page.keyboard.press("c");
    const single = page.getByRole("dialog", { name: "Close discussion" });
    await expect(single).toContainText("Plan the search");
    await expect(confirmation).toHaveCount(0);
    await single.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(close).toHaveAccessibleName("Close 2 sessions");
  });

  await test.step("held or pressed again, it asks once, and Cancel keeps the selection", async () => {
    await row("Compare the exports").focus();
    await hold();
    await expect(confirmation.getByRole("heading")).toHaveText("Close 2 selected sessions?");
    await hold();
    await expect(page.locator("dialog")).toHaveCount(1);
    await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
    await shot("confirmation");
    expect(await openTitles()).toEqual(before);
    await expect(shown).toHaveAttribute("aria-current", "true");
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(pressed).toHaveCount(2);
    await expect(close).toHaveAccessibleName("Close 2 sessions");
    expect(await openTitles()).toEqual(before);
  });

  await test.step("pressed while the sessions close, it starts nothing, and running work stays open", async () => {
    await toggle("Plan the search");
    const handle = await octave.app.evaluateHandle(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get("octave:command");
      const held = { asked: [] as string[], release: () => {} };
      const released = new Promise<void>(resolve => { held.release = resolve; });
      handlers.set("octave:command", async (event: unknown, input: { type: string; discussionId: string }) => {
        if (input.type === "discussion.close") {
          held.asked.push(input.discussionId);
          await released;
        }
        return original(event, input);
      });
      return held;
    });
    await page.keyboard.press("c");
    await expect(confirmation).toContainText("1 running child session will stay open.");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(close).toBeDisabled();
    await expect(page.locator("dialog")).toHaveCount(0);
    await hold();
    await expect(page.locator("dialog")).toHaveCount(0);
    await shot("closing");
    await handle.evaluate(held => held.release());
    await expect(page.locator(".close-notice")).toContainText("Still running and left open: Rank the results");
    await expect(close).toHaveCount(0);
    await expect.poll(openTitles).toEqual(["Agent diagnostics", "Passenger types", "Rank the results"]);
    const asked = await handle.evaluate(held => held.asked);
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked).toHaveLength(4);
  });
  await octave.quit();
});

test("C does nothing while the close button is disabled", async ({ lab }) => {
  const octave = await lab.open("close-key-stopped");
  const { page } = octave;
  for (const title of ["Agent diagnostics", "Passenger types"]) await octave.row("Octave", title).click({ modifiers: ["ControlOrMeta"] });
  const close = page.locator(".close-selected");
  await expect(close).toBeEnabled();
  await octave.app.evaluate(({ app }) => void process.kill(app.getAppMetrics().find(({ name }) => name === "Octave Core")!.pid, "SIGKILL"));
  await expect(close).toBeDisabled();
  await octave.row("Octave", "Agent diagnostics").focus();
  await page.keyboard.press("c");
  await expect(page.locator("dialog")).toHaveCount(0);
  await page.screenshot({ path: "test-reports/screenshots/close-key-disabled.png", animations: "disabled" });
  await octave.quit();
});

test("bulk close counts 95 idle children, reviews them and leaves 5 running", async ({ lab }) => {
  const families = Array.from({ length: 50 }, (_, index) => ({
    title: `Topic ${index + 1}`,
    children: [{ title: `Update ${index + 1}` }, { title: `Verify ${index + 1}`, running: index % 10 === 0 }],
  }));
  const { octave, page, row, confirmation, openTitles } = await openFamilies(lab, families);
  // Fold every group, so only the parents can be part of the range.
  await page.evaluate(() => (globalThis as any).document.querySelectorAll('.session-toggle[aria-expanded="true"]').forEach((toggle: any) => toggle.click()));
  const total = confirmation.locator("footer .primary");
  const everything = confirmation.getByRole("checkbox", { name: /^Include/ });
  const before = await openTitles();
  await row("Topic 50").click({ modifiers: ["ControlOrMeta"] });
  await row("Topic 1").click({ modifiers: ["Shift"] });
  await page.locator(".close-selected").click();

  await expect(confirmation.getByRole("heading")).toHaveText("Close 150 selected sessions?");
  await expect(confirmation).toContainText("5 running child sessions will stay open.");
  await expect(everything).toBeChecked();
  await expect(total).toHaveText(/^Close 145 sessions/);
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(await confirmation.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  await octave.screenshot("bulk-children-default");

  await everything.uncheck();
  await expect(total).toHaveText(/^Close 50 sessions/);
  await octave.screenshot("bulk-children-cleared");
  await everything.check();
  await confirmation.getByRole("button", { name: "Review" }).click();
  const runningChild = confirmation.getByRole("checkbox", { name: "Verify 1 Working" });
  await expect(runningChild).toBeDisabled();
  await confirmation.getByText("Verify 1", { exact: true }).click({ force: true });
  await expect(runningChild).not.toBeChecked();
  await octave.screenshot("bulk-children-review");
  await confirmation.getByRole("checkbox", { name: "Update 2 Open", exact: true }).uncheck();
  await expect(total).toHaveText(/^Close 144 sessions/);
  await expect(confirmation).toContainText("Include 94 of 95 children");
  await expect(everything).toMatchAriaSnapshot('- checkbox "Include 94 of 95 children" [checked=mixed]');
  await octave.screenshot("bulk-children-excluded");
  await everything.press("Space");
  await expect(everything).toBeChecked();
  await expect(total).toHaveText(/^Close 145 sessions/);
  await confirmation.getByRole("checkbox", { name: "Update 2 Open", exact: true }).uncheck();
  for (const [width, height] of [[1340, 840], [760, 480], [760, 420]] as const) {
    await page.setViewportSize({ width, height });
    await confirmation.getByRole("checkbox", { name: "Update 50 Open" }).scrollIntoViewIfNeeded();
    await expect(confirmation.getByRole("checkbox", { name: "Update 50 Open" })).toBeInViewport({ ratio: 1 });
    await expect(total).toBeInViewport({ ratio: 1 });
    await expect(everything).toBeInViewport({ ratio: 1 });
    await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeInViewport({ ratio: 1 });
    expect(await confirmation.evaluate(node => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth)).toBe(true);
    await octave.screenshot(`bulk-children-scrolled-${height}`);
  }
  await page.setViewportSize({ width: 1340, height: 840 });

  await confirmation.getByRole("button", { name: "Hide" }).click();
  await expect(total).toHaveText(/^Close 144 sessions/);
  // The parts of a dialog once fell on each other in the first frame after it closed (6135571a).
  const parts = await confirmation.evaluateHandle((node: any) => {
    const tops = () => [...node.children].map(({ offsetTop }) => offsetTop);
    const open = tops();
    const closing = new Promise<number[]>((resolve) => {
      const look = () => node.open ? node.ownerDocument.defaultView.requestAnimationFrame(look) : resolve(tops());
      look();
    });
    return { open, closing };
  });
  await page.keyboard.press("Escape");
  const { open, closing } = await parts.evaluate(async ({ open, closing }) => ({ open, closing: await closing }));
  expectNear(closing, open);
  await expect(page.locator("dialog")).toHaveCount(0);
  expect(await openTitles()).toEqual(before);
  await expect(page.locator(".close-selected")).toHaveAccessibleName("Close 150 sessions");

  await page.locator(".close-selected").click();
  await expect(total).toHaveText(/^Close 145 sessions/);
  await confirmation.getByRole("button", { name: "Review" }).click();
  await confirmation.getByRole("checkbox", { name: "Update 2 Open", exact: true }).uncheck();
  await total.click();
  await expect(page.locator(".close-notice")).toContainText("Still running and left open: ");
  const running = [1, 11, 21, 31, 41].map(index => `Verify ${index}`);
  for (const title of running) await expect(page.locator(".close-notice")).toContainText(title);
  expect(await openTitles()).toEqual(["Agent diagnostics", "Passenger types", "Update 2", ...running].sort());
  await expect(rows(octave, "Octave")).toHaveCount(8);
  await octave.screenshot("bulk-children-result");
  const last = page.locator(".projects .discussion:visible").last();
  await last.evaluate(element => element.scrollIntoView({ block: "end" }));
  const bottom = await last.evaluate(element => element.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(await page.locator(".close-notice").evaluate(element => element.getBoundingClientRect().top));
  await octave.quit();
});

test("bulk close takes collapsed children along and never more than what was selected", async ({ lab }) => {
  const family = (name: string) => ({ title: name, children: [{ title: `${name} one` }, { title: `${name} two` }] });
  const { octave, page, row, confirmation, openTitles } = await openFamilies(lab, [family("Search"), family("Export"), family("Import"), family("Reports")]);
  const select = (title: string) => row(title).click({ modifiers: ["ControlOrMeta"] });
  const fold = (title: string) => row(title).locator("..").locator(".session-toggle").click();
  const total = confirmation.locator("footer .primary");

  await test.step("both parents and all children leave, with one group collapsed", async () => {
    await fold("Search");
    await expect(row("Search").locator("..").locator(".session-toggle")).toHaveAttribute("aria-expanded", "false");
    await select("Search");
    await select("Export");
    await page.locator(".close-selected").click();
    await expect(total).toHaveText(/^Close 6 sessions/);
    await octave.screenshot("bulk-collapsed-before");
    await page.keyboard.press("ControlOrMeta+Enter");
    for (const title of ["Search", "Search one", "Search two", "Export", "Export one", "Export two"]) await expect(row(title)).toHaveCount(0);
    await octave.screenshot("bulk-collapsed-after");
  });

  await test.step("a child selected with its parent counts once, and one without it goes alone", async () => {
    await select("Import one");
    await select("Import");
    await select("Reports one");
    await page.locator(".close-selected").click();
    await expect(confirmation.getByRole("checkbox", { name: "Include 2 child sessions" })).toBeChecked();
    await expect(total).toHaveText(/^Close 4 sessions/);
    await total.click();
    await expect(row("Import")).toHaveCount(0);
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect.poll(openTitles).toEqual(["Agent diagnostics", "Passenger types", "Reports", "Reports two"]);
  });
  await octave.quit();
});

test("a brainstorm is selected, counted and deselected with its implementation sessions", async ({ lab }) => {
  const { octave, page, row, confirmation, openTitles } = await openFamilies(lab, [
    { title: "Search", children: [{ title: "Search one" }, { title: "Search two" }] },
    { title: "Export", children: [] },
  ]);
  const toggle = (title: string) => row(title).click({ modifiers: ["ControlOrMeta"] });
  const close = page.locator(".close-selected");
  const pressed = page.locator('.discussion[aria-pressed="true"]');
  const search = ["Search", "Search one", "Search two"];

  await toggle("Search");
  for (const title of search) await expect(row(title)).toHaveAttribute("aria-pressed", "true");
  await expect(close).toHaveAccessibleName("Close 3 sessions");
  await octave.screenshot("family-selected");
  await row("Search").locator("..").locator(".session-toggle").click();
  await expect(close).toHaveAccessibleName("Close 3 sessions");
  await octave.screenshot("family-selected-collapsed");
  await row("Search").locator("..").locator(".session-toggle").click();

  for (const title of search) {
    await toggle(title);
    await expect(pressed).toHaveCount(0);
    await toggle("Search");
    await expect(pressed).toHaveCount(3);
  }
  await toggle("Search");
  await toggle("Search one");
  await expect(pressed).toHaveCount(1);
  await toggle("Search");
  await expect(close).toHaveAccessibleName("Close 3 sessions");
  await close.click();
  await expect(confirmation.getByRole("heading")).toHaveText("Close 3 selected sessions?");
  await expect(confirmation.getByRole("checkbox", { name: "Include 2 child sessions" })).toBeChecked();
  await confirmation.getByRole("button", { name: "Review" }).click();
  await confirmation.getByRole("checkbox", { name: "Search one Open" }).uncheck();
  await octave.screenshot("family-close-review");
  await confirmation.getByRole("button", { name: "Close 2 sessions" }).click();
  await expect.poll(openTitles).toEqual(["Agent diagnostics", "Export", "Passenger types", "Search one"]);
  await octave.quit();
});

test("the sidebar fades to the divider only while more discussions remain below", async ({ lab }) => {
  const families = Array.from({ length: 20 }, (_, index) => ({ title: `Discussion ${index + 1}`, children: [] }));
  const { octave, page } = await openFamilies(lab, families);
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1000, 594));
  const projects = page.locator(".projects");
  const divider = page.locator(".instance");
  const before = (await divider.boundingBox())!;
  const list = (await projects.boundingBox())!;
  // The fade once ended above the divider, or stayed at the end of the list (be22e0c0).
  expectNear(list.y + list.height, before.y);
  const fade = /linear-gradient/;
  await expect(projects).toHaveCSS("mask-image", fade);
  await projects.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(projects).toHaveCSS("mask-image", "none");
  expectNear(await divider.boundingBox(), before);
  await projects.evaluate(node => { node.scrollTop = 0; });
  await expect(projects).toHaveCSS("mask-image", fade);
  await page.getByRole("button", { name: "Toggle Octave", exact: true }).click();
  await expect(projects).toHaveCSS("mask-image", "none");
  await octave.quit();
});

test("dropping a session down the scrolled sidebar preserves neighbor motion", async ({ lab }) => {
  const families = Array.from({ length: 20 }, (_, index) => ({ title: `Topic ${index + 1}`, children: [] }));
  const { octave, page, row } = await openFamilies(lab, families);
  await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(1000, 594));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const projects = page.locator(".projects");
  await projects.evaluate(node => { node.scrollTop = 120; });
  const titles = rows(octave, "Octave");
  const order = await titles.allTextContents();
  const top = async (title: string) => (await row(title).boundingBox())!.y;
  const scroll = () => projects.evaluate(node => node.scrollTop);
  const fixed = order[4]!;
  const before = await top(fixed);
  // A drop further down once moved the whole list and started the glide of the neighbor again (9ebe8606).
  const held = order[5]!;
  for (const distance of [1, 3]) {
    const index = order.indexOf(held);
    const neighbor = row(order[index + 1]!).locator("xpath=ancestor::li[1]");
    const box = (await row(held).boundingBox())!;
    const destination = await top(order[index + distance]!);
    const x = box.x + box.width / 2;
    await page.mouse.move(x, box.y + box.height / 2);
    await page.mouse.down();
    if (distance === 1) {
      // Hold the neighbor partway through its glide even on a slow test runner.
      await neighbor.evaluate(node => {
        const observer = new node.ownerDocument.defaultView.MutationObserver(() => {
          const motion = node.getAnimations()[0];
          if (!motion) return;
          observer.disconnect();
          motion.pause();
          motion.currentTime = 30;
        });
        observer.observe(node, { attributes: true, attributeFilter: ["style"] });
      });
    }
    await page.mouse.move(x, destination + box.height / 2 - 5);
    await expect(page.locator(".discussion-list[data-moving]")).toHaveCount(1);
    if (distance === 3) {
      await neighbor.evaluate(node => Promise.all(node.getAnimations().map((motion: any) => motion.finished)));
      await octave.screenshot("sidebar-drag");
    }
    const y = (await neighbor.boundingBox())!.y;
    expectNear(await top(held), destination - 5, 3);
    await page.mouse.up();
    const released = await top(held);
    expect(released).toBeGreaterThanOrEqual(destination - 8);
    expect(released).toBeLessThanOrEqual(destination + 1);
    expectNear(await top(fixed), before);
    expectNear(await scroll(), 120);
    expectNear((await neighbor.boundingBox())!.y, y);
    expect(await neighbor.evaluate(node => node.getAnimations().map((motion: any) => motion.playState))).toEqual(distance === 1 ? ["paused"] : []);
    if (distance === 1) await neighbor.evaluate(node => node.getAnimations()[0].play());
    order.splice(index, 1);
    order.splice(index + distance, 0, held);
    await expect(titles).toHaveText(order);
    await expect.poll(async () => Math.abs((await top(held)) - destination)).toBeLessThanOrEqual(1);
    await expect.poll(async () => Math.abs((await neighbor.boundingBox())!.y - box.y)).toBeLessThanOrEqual(1);
    expectNear(await top(fixed), before);
    expectNear(await scroll(), 120);
  }
  await octave.screenshot("sidebar-dropped");
  await octave.quit();
});

test("selected sessions move together", async ({ lab }) => {
  const { octave, page, row } = await openFamilies(lab, [
    { title: "Alpha", children: [] },
    { title: "Bravo", children: [{ title: "Bravo one" }, { title: "Bravo two" }] },
    { title: "Charlie", children: [] },
    { title: "Delta", children: [] },
    { title: "Echo", children: [{ title: "Echo one" }] },
    { title: "Foxtrot", children: [] },
  ]);
  await page.evaluate(async projectId => {
    const { octave } = globalThis as unknown as { octave: OctaveBridge };
    for (const title of ["Other one", "Other two"]) {
      await octave.createDiscussion(title, projectId);
      await octave.renameDiscussion(title, title);
    }
  }, fixtureIds.oes);
  await expect(rows(octave, "OES")).toHaveCount(3);
  const roots = page.getByRole("region", { name: "Octave", exact: true }).locator(".discussion-list > li > .session-row .title");
  const item = (title: string) => page.locator(".discussion-list > li").filter({ has: page.locator(":scope > .session-row").getByText(title, { exact: true }) });
  const toggle = (title: string) => row(title).click({ modifiers: ["ControlOrMeta"] });
  const pressed = page.locator('.discussion[aria-pressed="true"]');
  const pressedTitles = async () => (await pressed.locator(".title").allTextContents()).sort();
  const close = page.locator(".close-selected");
  const moving = page.locator(".discussion-list[data-moving]");
  /** Leaves the row in hand, so that the caller can drop or cancel. */
  async function drag(from: string, by: number) {
    // Hovering waits until the row has glided back from the step before. Otherwise the pointer lands on its neighbor.
    await row(from).hover();
    const box = (await row(from).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + by, { steps: 8 });
    await expect(moving).toHaveCount(1);
  }

  const start = await roots.allTextContents();
  expect(start).toEqual(expect.arrayContaining(["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"]));
  const other = await rows(octave, "OES").allTextContents();
  const without = (titles: string[]) => start.filter(title => !titles.includes(title));
  const group = start.filter(title => ["Bravo", "Delta", "Foxtrot"].includes(title));
  const selection = ["Bravo", "Bravo one", "Bravo two", "Delta", "Echo one", "Foxtrot", "Other one"];

  for (const title of ["Bravo", "Delta", "Foxtrot", "Echo one"]) await toggle(title);
  await octave.row("OES", "Other one").click({ modifiers: ["ControlOrMeta"] });
  await expect(close).toHaveAccessibleName("Close 7 sessions");
  const opened = page.locator('.discussion[aria-current="true"]');
  const openedTitles = await opened.allTextContents();

  await test.step("Esc restores the order and keeps the selection", async () => {
    await drag("Delta", 60);
    await page.keyboard.press("Escape");
    await expect(moving).toHaveCount(0);
    await page.mouse.up();
    await expect(roots).toHaveText(start);
    expect(await pressedTitles()).toEqual(selection);
  });

  await test.step("separated rows gather into one block and land together", async () => {
    await drag("Delta", 500);
    await expect.poll(async () => {
      const boxes = await Promise.all(group.map(async (title) => (await item(title).boundingBox())!));
      return boxes.slice(1).every(({ y }, index) => { const gap = y - boxes[index]!.y - boxes[index]!.height; return gap > -2 && gap < 12; });
    }).toBe(true);
    await octave.screenshot("group-drag-bottom");
    await page.mouse.up();
    await expect(roots).toHaveText([...without(group), ...group]);
    expect(await pressedTitles()).toEqual(selection);
    await expect(close).toHaveAccessibleName("Close 7 sessions");
    await expect(item("Bravo").locator(".sessions .title")).toHaveCount(2);
    await expect(item("Echo").locator(".sessions .title")).toHaveText(["Echo one"]);
    await expect(rows(octave, "OES")).toHaveText(other);
    expect(await opened.allTextContents()).toEqual(openedTitles);
    await octave.screenshot("group-dropped");
  });

  await test.step("Alt+Up and Alt+Down move the block one place and keep the focus", async () => {
    const rest = without(group);
    await row("Delta").press("Alt+ArrowUp");
    await expect(roots).toHaveText([...rest.slice(0, -1), ...group, rest.at(-1)!]);
    await expect(row("Delta")).toBeFocused();
    await row("Delta").press("Alt+ArrowDown");
    await expect(roots).toHaveText([...rest, ...group]);
    await expect(row("Delta")).toBeFocused();
    await row("Delta").press("Alt+ArrowDown");
    await expect(roots).toHaveText([...rest, ...group]);
    expect(await pressedTitles()).toEqual(selection);
  });

  await test.step("an unselected row moves alone", async () => {
    const before = await roots.allTextContents();
    const index = before.indexOf("Charlie");
    await drag("Charlie", -500);
    await octave.screenshot("group-drag-unselected");
    await page.mouse.up();
    await expect(roots).toHaveText(["Charlie", ...before.toSpliced(index, 1)]);
    expect(await pressedTitles()).toEqual(selection);
  });

  await test.step("the order survives a restart", async () => {
    const flat = await rows(octave, "Octave").allTextContents();
    await octave.quit();
    // The implementations exist only in this window, so their sessions now stand below their brainstorm.
    const again = await lab.open("families");
    await expect(rows(again, "Octave")).toHaveText(flat);
    await expect(rows(again, "OES")).toHaveText(other);
    await again.quit();
  });
});

test("discussions without sessions read as sessions of their own below an open group", async ({ lab }) => {
  const { octave, page, row } = await openFamilies(lab, [
    { title: "Search", children: [{ title: "Search one" }] },
    { title: "Export", children: [] },
    { title: "Reports", children: [{ title: "Reports one" }] },
    { title: "Import", children: [] },
    { title: "Spelling", children: [] },
  ]);
  const list = page.getByRole("region", { name: "Octave", exact: true }).locator(".discussion-list");
  const roots = list.locator("> li > .session-row .title");
  const item = (title: string) => list.locator("> li").filter({ has: page.locator(":scope > .session-row").getByText(title, { exact: true }) });
  const toggle = (title: string) => item(title).locator(".session-toggle");
  const marker = (title: string) => row(title).locator(".discussion-marker");
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const gapBelow = async (title: string) => {
    const titles = await roots.allTextContents();
    const [own, next] = [await box(item(title)), await box(item(titles[titles.indexOf(title) + 1]!))];
    return next.y - own.y - own.height;
  };
  const select = (title: string) => row(title).click({ modifiers: ["ControlOrMeta"] });
  const edges = (title: string) => row(title).locator("..").evaluate((node: any) => {
    const outline = node.ownerDocument.defaultView.getComputedStyle(node, "::after");
    return [outline.borderTopWidth, outline.borderBottomWidth].map((width: string) => width !== "0px");
  });
  async function order(titles: string[]) {
    // Each title goes to the end in turn, which leaves them all in this order.
    for (const title of titles) {
      for (let step = 0; step < 8; step += 1) await row(title).press("Alt+ArrowDown");
    }
    expect((await roots.allTextContents()).slice(-titles.length)).toEqual(titles);
  }
  await order(["Search", "Export", "Reports", "Import", "Spelling"]);

  await test.step("the marker stands where the arrow does", async () => {
    await expect(marker("Export")).toHaveCount(1);
    await expect(toggle("Export")).toHaveCount(0);
    await expect(marker("Search")).toHaveCount(0);
    await expect(marker("Search one")).toHaveCount(0);
    const [bubble, arrow] = [await box(marker("Export")), await box(toggle("Search"))];
    expectNear(bubble.x + bubble.width / 2, arrow.x + arrow.width / 2);
    expectNear((await box(row("Export").locator(".title"))).x, (await box(row("Search").locator(".title"))).x);
    await row("Export").hover();
    await octave.screenshot("hierarchy-hovered");
    await row("Export").click();
    await expect(marker("Export")).toBeVisible();
    await octave.screenshot("hierarchy-selected");
  });

  await test.step("only an open group has a gap, and only before another session", async () => {
    await expect.poll(() => gapBelow("Search")).toBeGreaterThan(2);
    expect(await gapBelow("Export")).toBeLessThanOrEqual(1);
    await toggle("Search").click();
    await expect.poll(() => gapBelow("Search")).toBeLessThanOrEqual(1);
    await octave.screenshot("hierarchy-collapsed");
    await toggle("Search").click();
    await expect.poll(() => gapBelow("Search")).toBeGreaterThan(2);
    // At the end of a project there is no next session.
    const fold = page.getByRole("region", { name: "Octave", exact: true }).locator(".project-fold");
    const spaceAtEnd = async () => {
      const [all, last] = [await box(fold), await box(item((await roots.allTextContents()).at(-1)!))];
      return all.y + all.height - last.y - last.height;
    };
    expect(await spaceAtEnd()).toBeLessThanOrEqual(1);
    await order(["Reports"]);
    await expect.poll(spaceAtEnd).toBeLessThanOrEqual(1);
    await octave.screenshot("hierarchy-open-group-last");
    await order(["Import", "Spelling"]);
  });

  await test.step("a selection closes its outline on both sides of the gap", async () => {
    for (const title of ["Search", "Export"]) await select(title);
    expect(await edges("Search")).toEqual([true, false]);
    expect(await edges("Search one")).toEqual([false, true]);
    expect(await edges("Export")).toEqual([true, true]);
    await octave.screenshot("hierarchy-selection");
    await toggle("Search").click();
    expect(await edges("Search")).toEqual([true, false]);
    expect(await edges("Export")).toEqual([false, true]);
    await octave.screenshot("hierarchy-selection-collapsed");
    await toggle("Search").click();
    await expect.poll(() => gapBelow("Search")).toBeGreaterThan(2);
  });

  await page.emulateMedia({ reducedMotion: "reduce" });
  /** Holds a row with its top at the given place, then drops it and compares where everything stands. */
  async function dragTo(title: string, top: number, name: string) {
    await row(title).hover();
    const from = await box(row(title));
    const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + top - from.y, { steps: 6 });
    await expect(page.locator(".discussion-list[data-moving]")).toHaveCount(1);
    const places = async () => {
      const titles = await roots.allTextContents();
      return Object.fromEntries(await Promise.all(titles.map(async other => [other, (await box(item(other))).y] as const)));
    };
    const held = await places();
    const line = (await box(list.locator(".insertion"))).y;
    await octave.screenshot(name);
    const outline = [await edges("Search one"), await edges("Export")];
    await page.mouse.up();
    await expect(page.locator(".discussion-list[data-moving]")).toHaveCount(0);
    return { held, line, outline, dropped: await places() };
  }

  await test.step("a selection keeps its gap in hand and lands with it", async () => {
    const { held, line, outline, dropped } = await dragTo("Search", (await box(item("Import"))).y - 111 + 2, "hierarchy-drag-selection");
    expect(outline).toEqual([[false, true], [true, true]]);
    expect((await roots.allTextContents()).slice(-5)).toEqual(["Reports", "Search", "Export", "Import", "Spelling"]);
    expectNear(dropped["Search"], line, 2);
    expectNear(dropped["Export"]! - dropped["Search"]!, held["Export"]! - held["Search"]!, 2);
    for (const title of ["Reports", "Import", "Spelling"]) expectNear(dropped[title], held[title], 2);
    await page.keyboard.press("Escape");
  });

  await test.step("a row dragged past open groups lands on the line, and the others stay", async () => {
    for (const [index, target] of ["Search", "Reports"].entries()) {
      const { held, line, dropped } = await dragTo("Spelling", (await box(item(target))).y + 2, `hierarchy-drag-past-${index + 1}`);
      const titles = await roots.allTextContents();
      expect(titles[titles.indexOf("Spelling") + 1]).toBe(target);
      expectNear(dropped["Spelling"], line, 2);
      for (const title of titles.filter(title => title !== "Spelling")) expectNear(dropped[title], held[title], 2);
    }
  });

  await test.step("an open group lands at the end and comes back", async () => {
    const last = await box(item((await roots.allTextContents()).at(-1)!));
    const down = await dragTo("Search", last.y + last.height - 70, "hierarchy-drag-group-last");
    expect((await roots.allTextContents()).at(-1)).toBe("Search");
    expectNear(down.dropped["Search"], down.line, 2);
    for (const title of ["Reports", "Export", "Import", "Spelling"]) expectNear(down.dropped[title], down.held[title], 2);
    const up = await dragTo("Search", (await box(item("Export"))).y + 2, "hierarchy-drag-group-back");
    expectNear(up.dropped["Search"], up.line, 2);
    for (const title of ["Reports", "Export", "Import", "Spelling"]) expectNear(up.dropped[title], up.held[title], 2);
  });

  await test.step("an implementation on its own keeps its diamond, in the same column", async () => {
    await page.evaluate(async () => {
      const { octave } = globalThis as unknown as { octave: OctaveBridge };
      const { discussions } = await octave.getWorkspace();
      await octave.closeDiscussion(discussions.find(({ title }) => title === "Reports")!.id);
    });
    await expect(row("Reports")).toHaveCount(0);
    const diamond = item("Reports one").locator("> .session-row > .discussion > svg");
    await expect(diamond).toBeVisible();
    await expect(marker("Reports one")).toHaveCount(0);
    expectNear((await box(diamond)).x, (await box(marker("Import"))).x);
    await octave.screenshot("hierarchy-standalone");
  });
  await octave.quit();
});

test("project pages and independent folding keep linked discussions and Ideas separate", async ({ lab }) => {
  const octave = await lab.open("projects");
  const { page } = octave;
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const title = page.getByLabel("Project name");
  await button("Octave").click();
  await expect(title).toHaveValue("Octave");
  await expect(page.locator(".project-page nav button")).toHaveText(["Settings", "Knowledge", "History", "Git"]);
  await octave.screenshot("project-settings");
  await title.fill("Edited");
  await button("OES").click();
  await expect(title).toHaveValue("OES");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const fold = page.getByRole("region", { name: "Edited", exact: true }).locator(".project-fold");
  await button("Toggle Edited").click();
  await expect(octave.row("Edited", "Passenger types")).toBeHidden();
  await expect(octave.row("OES", "Passenger types")).toBeVisible();
  await button("Edited menu").click();
  await expect(title).toHaveValue("OES");
  await expect(button("Toggle Edited")).toHaveAttribute("aria-expanded", "false");
  await octave.screenshot("project-menu");
  await button("Ideas").click();
  await expect(page.locator(".ideas header")).toContainText("Edited");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await button("Edited").click();
  await expect(title).toHaveValue("Edited");
  await button("Knowledge").click();
  await expect(page.getByRole("heading", { name: /^Rules/ })).toBeVisible();
  await octave.screenshot("project-knowledge");
  await button("Edited ideas").click();
  await expect(page.locator(".ideas header")).toContainText("Edited");
  await expect(button("Toggle Edited")).toHaveAttribute("aria-expanded", "false");
  await octave.screenshot("project-ideas");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await button("Toggle Edited").click();
  expect(await fold.evaluate(node => node.getAnimations().length)).toBe(0);
  await expect(octave.row("Edited", "Passenger types")).toBeVisible();
  await expect(rows(octave, "Edited")).toHaveText(["Agent diagnostics", "Passenger types"]);
});

for (const focused of [true, false]) {
  test(`session activity while Octave is ${focused ? "focused" : "in the background"}`, async ({ lab }) => {
    const octave = await lab.open("session-activity");
    const { page, app } = octave;
    // The test window stays hidden. Capture notifications without sending them to the OS.
    await app.evaluate(({ BrowserWindow, Notification }, focused) => {
      BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.isFocused = () => focused;
      Notification.isSupported = () => true;
      const notices: string[] = [];
      Object.assign(globalThis, { notices });
      Notification.prototype.show = function () { notices.push(this.body); };
    }, focused);
    await page.evaluate(async focused => {
      Object.assign((globalThis as unknown as { document: object }).document, { hasFocus: () => focused });
      await (globalThis as unknown as { octave: OctaveBridge }).octave.notifications({ attention: true, completed: true });
    }, focused);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const divider = page.getByRole("separator", { name: "Resize sidebar" });
    for (let i = 0; i < 7; i++) await divider.press("ArrowRight");
    await octave.row("Octave", "Agent diagnostics").click();
    await page.mouse.move(500, 300);
    const row = octave.row("Octave", "Passenger types");
    const ring = row.locator("[data-activity]");
    const allRings = page.locator("[data-activity]");
    type RingAnimation = { pause(): void; currentTime: number; effect: { getTiming(): { duration: number; delay: number } } };
    // The rings once stopped at once in the middle of a pulse. They now fade out before each pause and at the end (5ca70591).
    async function check(status: string) {
      await expect(row).toContainText(status);
      await expect(allRings).toHaveCount(1);
      const { timings, opacity } = await ring.evaluate(element => {
        const animations: RingAnimation[] = element.getAnimations();
        const timings = animations.map(animation => {
          animation.pause();
          const { delay, duration } = animation.effect.getTiming();
          return [Math.round(delay), Math.round(duration)];
        });
        // Sample the start, each peak and the midpoint of each pause.
        const opacity = [0, 470, 1155, 1660, 2345, 2850].map(time => {
          for (const animation of animations) animation.currentTime = time;
          return Math.round(Number((globalThis as any).getComputedStyle(element).opacity) * 100);
        });
        return { timings, opacity };
      });
      expect(timings).toEqual(focused ? [0, 1190, 2380].flatMap(delay => [[delay, 1120], [delay, 1120]]) : []);
      expect(opacity).toEqual(focused ? [0, 85, 0, 85, 0, 85] : [0, 0, 0, 0, 0, 0]);
      if (focused && process.env["OCTAVE_SCREENSHOTS"]) {
        await page.locator(".sidebar").screenshot({ path: join(process.env["OCTAVE_SCREENSHOTS"], status + ".png") });
      }
    }
    await octave.deliver(6);
    await check("Question");
    const toggle = page.getByRole("button", { name: "Toggle Octave" });
    await toggle.click();
    await expect(octave.row("OES", "Passenger types").locator("[data-activity]")).toBeVisible();
    await expect(allRings).toHaveCount(1);
    await toggle.click();
    await expect(ring).toBeVisible();
    await row.click();
    expect(await allRings.evaluateAll(elements => elements.flatMap(el => el.getAnimations()))).toEqual([]);
    await page.getByRole("button", { name: "Allow once" }).click();
    await octave.row("Octave", "Agent diagnostics").click();
    await octave.deliver(3);
    await check("New");
    if (focused) {
      await ring.evaluate(element => { for (const animation of element.getAnimations()) animation.finish(); });
      await expect(ring).toHaveCSS("opacity", "0");
      await expect(row).toContainText("New");
    }
    expect(await app.evaluate(() => (globalThis as unknown as { notices: string[] }).notices)).toEqual(
      focused ? [] : ["An agent needs your permission.", "An agent finished replying."],
    );
    // Replay a failure after partial output has already marked the discussion unread.
    const snapshot = await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace());
    const run = snapshot.runs.find(run => run.id === checkoutRun)!;
    const change = async (status: string) => {
      await app.evaluate(({ BrowserWindow }, { channel, event }) => {
        BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.webContents.send(channel, event);
      }, { channel: channels.workspaceEvent, event: { type: "run.changed", sequence: ++snapshot.sequence, run: { ...run, status } } });
    };
    await change("failed");
    await check("Failed");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await change("streaming");
    await expect(row).toContainText("Working");
    await change("completed");
    await expect(row).toContainText("New");
    expect(await ring.evaluate(el => el.getAnimations().length)).toBe(0);
    await row.click();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await change("failed");
    await expect(row).toContainText("Failed");
    expect(await allRings.evaluateAll(elements => elements.flatMap(el => el.getAnimations()))).toEqual([]);
    await octave.quit();
  });
}

test.describe("New project page", () => {
  const parts = ({ page }: Instance) => {
    const form = page.getByRole("form", { name: "New project" });
    return {
      form,
      name: form.getByRole("textbox", { name: "Project name" }),
      plus: page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "New project", exact: true }),
      create: form.getByRole("button", { name: "Create project" }),
      cancel: form.getByRole("button", { name: "Cancel" }),
      projects: page.locator(".sidebar .project-link"),
    };
  };

  test("opens with every setting in view, and cancelling returns to the previous work", async ({ lab }) => {
    const octave = await lab.open("new-project");
    const { page } = octave;
    const { form, name, plus, create, cancel, projects } = parts(octave);
    const before = await projects.allTextContents();
    const everything = async () => {
      await expect(name).toBeFocused();
      await expect(form.getByRole("radiogroup", { name: "Color" })).toBeVisible();
      await expect(form.getByRole("button", { name: "Add repository…" })).toBeVisible();
      await expect(field(form, "Default model")).toBeVisible();
      await expect(page.locator("dialog")).toHaveCount(0);
    };

    await octave.row("Octave", "Agent diagnostics").click();
    await plus.click();
    await everything();
    await expect(plus).toHaveAttribute("aria-current", "page");
    await expect(name).toHaveValue("");
    await octave.screenshot("new-project-empty");

    await test.step("a blank name goes nowhere", async () => {
      for (const blank of ["", "   "]) {
        await name.fill(blank);
        await expect(create).toBeDisabled();
        await name.press("Enter");
        await name.press("ControlOrMeta+Enter");
        await expect(form).toBeVisible();
      }
      expect(await projects.allTextContents()).toEqual(before);
    });

    await test.step("asked for again, it takes the focus back and keeps the name", async () => {
      await name.fill("Harbor");
      await plus.click();
      await everything();
      await expect(name).toHaveValue("Harbor");
    });

    await test.step("a look at other work from the sidebar loses nothing", async () => {
      await octave.row("OES", "Passenger types").click();
      await expect(form).toHaveCount(0);
      await expect(octave.message).toBeVisible();
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Projects" }).click();
      await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "New project" }).click();
      await everything();
      await expect(name).toHaveValue("Harbor");
    });

    await test.step("cancelling returns to a discussion or a project page", async () => {
      await cancel.click();
      await expect(octave.row("OES", "Passenger types")).toHaveAttribute("aria-current", "true");
      await expect(octave.message).toBeVisible();

      await page.getByRole("button", { name: "OES", exact: true }).click();
      await page.getByRole("button", { name: "Knowledge", exact: true }).click();
      await plus.click();
      await everything();
      await expect(name).toHaveValue("");
      await cancel.click();
      await expect(page.getByRole("heading", { name: /^Rules/ })).toBeVisible();

      expect(await projects.allTextContents()).toEqual(before);
    });
    await octave.quit();
  });

  test("Enter creates it from a name alone, and also with every setting", async ({ lab }) => {
    const octave = await lab.open("new-project-create");
    const { page } = octave;
    const { form, name, plus, create, projects } = parts(octave);
    await plus.click();
    await name.fill("Harbor");
    await name.press("Enter");
    await expect(projects.filter({ hasText: "Harbor" })).toHaveCount(1);
    await expect(octave.message).toBeFocused();
    await expect(form).toHaveCount(0);

    const path = createRepository(join(lab.root, "lighthouse"), { "README.md": "# Lighthouse\n" });
    await octave.app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] })), path);
    await plus.click();
    await name.fill("Lighthouse");
    await form.getByRole("radio", { name: "Teal" }).check();
    await chooseModel(page, "Default model", "Detailed");
    await choose(page, "Thinking level", "High");
    await form.getByRole("button", { name: "Add repository…" }).click();
    await expect(form.getByRole("button", { name: "Remove repository lighthouse" })).toBeVisible();
    await octave.screenshot("new-project-filled");
    await octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setSize(760, 600));
    await create.scrollIntoViewIfNeeded();
    expect(await page.locator(".project-page").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await octave.screenshot("new-project-narrow");
    // Nothing on the page has the focus.
    await form.getByRole("heading", { name: "General" }).click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(projects.filter({ hasText: "Lighthouse" })).toHaveCount(1);
    const saved = await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace().then(({ projects: all, repositories }) => {
      const project = all.find((item) => item.name === "Lighthouse")!;
      return { agent: project.agentOverride?.selection, repositories: repositories.filter(({ projectId }) => projectId === project.id).map((item) => item.name) };
    }));
    expect(saved).toEqual({ agent: expect.objectContaining({ modelId: expect.any(String), thinkingId: expect.any(String) }), repositories: ["lighthouse"] });
    await octave.quit();
  });

  test("the folder picker starts in the home folder, and other pickers keep their start", async ({ lab }) => {
    const octave = await lab.open("new-project-picker");
    const { page } = octave;
    const { form, plus, projects } = parts(octave);
    const before = await projects.allTextContents();
    const home = await octave.app.evaluate(({ app }) => app.getPath("home"));
    /** Answers the next dialog with this folder, or cancels it, and returns where the dialog started. */
    const startOf = async (folder: string | undefined, open: () => Promise<void>) => {
      await octave.app.evaluate(({ dialog }, picked) => {
        const state = globalThis as unknown as { pickerOptions?: object };
        delete state.pickerOptions;
        dialog.showOpenDialog = (...args: object[]) => {
          state.pickerOptions = args.at(-1)!;
          return Promise.resolve({ canceled: picked === undefined, filePaths: picked === undefined ? [] : [picked] });
        };
      }, folder);
      await open();
      const options = () => octave.app.evaluate(() => (globalThis as unknown as { pickerOptions?: { defaultPath?: string } }).pickerOptions);
      await expect.poll(options).toBeDefined();
      return (await options())!.defaultPath;
    };

    await plus.click();
    const add = form.getByRole("button", { name: "Add repository…" });
    const remove = form.getByRole("button", { name: /^Remove repository/ });
    expect(await startOf(undefined, () => add.click())).toBe(home);
    await expect(add).toBeEnabled();
    await expect(remove).toHaveCount(0);
    const problem = form.getByRole("region", { name: "Repositories" }).getByRole("alert");
    await expect(problem).toHaveCount(0);
    expect(await projects.allTextContents()).toEqual(before);

    expect(await startOf(lab.root, () => add.click())).toBe(home);
    await expect(problem).toContainText("not a Git working tree");
    await expect(remove).toHaveCount(0);

    // A folder was picked elsewhere, and the next dialog still starts at home.
    const path = createRepository(join(lab.root, "jetty"), { "README.md": "# Jetty\n" });
    expect(await startOf(path, () => add.click())).toBe(home);
    await expect(form.getByRole("button", { name: "Remove repository jetty" })).toBeVisible();
    expect(await startOf(undefined, () => add.click())).toBe(home);
    await expect(remove).toHaveCount(1);
    await octave.screenshot("new-project-picker");

    await page.getByRole("button", { name: "Octave", exact: true }).click();
    const settings = page.getByRole("form", { name: "Project settings" });
    const addPath = settings.getByRole("button", { name: "Add repository", exact: true });
    expect(await startOf(path, () => addPath.click())).toBeUndefined();
    const field = settings.getByLabel("Repository path");
    await expect(field).toHaveValue(path);
    expect(await startOf(undefined, () => settings.getByRole("button", { name: "Browse…" }).click())).toBe(path);
    await expect(field).toBeEnabled();
    await field.fill("~/work/example");
    expect(await startOf(undefined, () => field.press("Enter"))).toBe(join(home, "work/example"));
    await expect(field).toHaveValue(path);
    await octave.quit();
  });

  test("a failed save keeps what was entered, also after leaving, and a retry creates one project", async ({ lab }) => {
    const octave = await lab.open("new-project-failure");
    const { form, name, plus, cancel, create, projects } = parts(octave);
    const fail = await delayNextComment(octave, "project.create");
    await plus.click();
    await name.fill("Harbor");
    await name.press("Enter");
    await expect(name).toBeDisabled();
    await expect(cancel).toBeDisabled();
    await octave.row("OES", "Passenger types").click();
    await fail();
    await expect(octave.message).toBeVisible();
    await plus.click();
    await expect(form.getByRole("alert")).toHaveText("The project was not created. Try again.");
    await expect(name).toHaveValue("Harbor");
    await octave.screenshot("new-project-failed");
    await create.click();
    await expect(projects.filter({ hasText: "Harbor" })).toHaveCount(1);
    await expect(form).toHaveCount(0);
    await octave.quit();
  });

  test("a project that is created after leaving does not interrupt, and says when its repositories were not saved", async ({ lab }) => {
    const octave = await lab.open("new-project-late");
    const { page } = octave;
    const { form, name, plus, projects } = parts(octave);
    const path = createRepository(join(lab.root, "pier"), { "README.md": "# Pier\n" });
    await octave.app.evaluate(({ dialog, ipcMain }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
      const original = (ipcMain as any)._invokeHandlers.get("octave:command");
      ipcMain.removeHandler("octave:command");
      ipcMain.handle("octave:command", async (event, input) => {
        if (input.type === "repositories.save") throw new Error("Save interrupted");
        if (input.type === "project.create") await new Promise<void>((resolve) => void ((globalThis as any).goOn = resolve));
        return original(event, input);
      });
    }, path);
    await plus.click();
    await name.fill("Pier");
    await form.getByRole("button", { name: "Add repository…" }).click();
    await expect(form.getByRole("button", { name: "Remove repository pier" })).toBeVisible();
    await name.press("Enter");
    await expect(name).toBeDisabled();
    await octave.row("OES", "Passenger types").click();
    await octave.app.evaluate(() => (globalThis as any).goOn());
    await expect(projects.filter({ hasText: "Pier" })).toHaveCount(1);
    await expect(page.getByText("The repositories of Pier were not saved.")).toBeVisible();
    await expect(octave.row("OES", "Passenger types")).toHaveAttribute("aria-current", "true");
    await plus.click();
    await expect(name).toHaveValue("");
    await octave.quit();
  });
});

test("project settings apply independently across navigation and retry", async ({ lab }) => {
  const octave = await lab.open("instant");
  const { page } = octave;
  const fail = await delayNextComment(octave, "project.update");
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Projects", exact: true }).click();
  await octave.screenshot("projects-list");
  await settings.getByRole("button", { name: /^Octave / }).click();
  await expect(settings).toHaveCount(0);
  const name = page.getByLabel("Project name");
  await expect(name).toHaveValue("Octave");
  await expect(page.getByRole("button", { name: /Save changes|Cancel/ })).toHaveCount(0);
  await octave.screenshot("project-initial");
  await name.fill("");
  await expect(page.getByRole("alert")).toHaveText("Enter a project name.");
  await page.getByRole("radio", { name: "Blue" }).check();
  await octave.screenshot("project-empty");
  await name.fill("Bay");
  await name.pressSequentially("view");
  await page.getByRole("button", { name: "OES", exact: true }).click();
  await expect(name).toHaveValue("OES");
  await fail();
  await page.getByRole("button", { name: "Bayview", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("project color");
  await octave.screenshot("project-retry");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  if (process.env["OCTAVE_SCREENSHOTS"]) await page.screenshot({ path: join(process.env["OCTAVE_SCREENSHOTS"], "project-saved.png") });
  await octave.quit();
  const again = await lab.open("instant");
  await again.page.getByRole("button", { name: "Bayview", exact: true }).click();
  await expect(again.page.getByRole("radio", { name: "Blue" })).toBeChecked();
  await again.quit();
});
