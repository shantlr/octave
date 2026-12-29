import { join } from "node:path";
import { rmSync } from "node:fs";
import { repositoryRoot } from "../../tools/launch.ts";
import { expect, test, type Instance } from "../support/lab.ts";
import { updateCheckout } from "../support/update-demo.ts";

/** The line keeps its last words while it slides away, and cannot be used then. */
const openNotice = ".update-fold:not([inert]) .update-notice";
const clickMenu = (octave: Instance, label: string) =>
  octave.app.evaluate(({ Menu }, name) => Menu.getApplicationMenu()!.items[0]!.submenu!.items.find((item) => item.label === name)!.click(), label);
const canRebuild = (octave: Instance) => octave.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById("rebuild")?.enabled);

test("Settings compares the build with main, follows a rebuild, and the new app says that it is the result", async ({ lab }) => {
  test.skip(process.platform !== "darwin", "The app menu is only on macOS");
  const demo = updateCheckout(join(lab.root, "sample-app"));
  const octave = await lab.open("updates", { updates: { checkout: demo.checkout, revision: demo.installed } });
  const { page } = octave;
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const notice = page.locator(openNotice);
  const shortcut = page.getByRole("button", { name: "Update available · 2 commits" });

  await test.step("the shortcut beside Settings leads to Updates and starts nothing", async () => {
    const settings = page.getByRole("button", { name: "Settings", exact: true });
    const tip = (button: string) => page.evaluate<string>(`getComputedStyle(document.querySelector("${button}"), "::after").content`);
    await expect(shortcut).toBeVisible();
    await octave.screenshot("update-shortcut");
    const [left, right] = [(await shortcut.boundingBox())!, (await settings.boundingBox())!];
    expect(left.y).toBe(right.y);
    expect(right.x - left.x - left.width).toBe(2);
    expect(await tip(".open-updates")).toBe("none");
    await shortcut.hover();
    expect(await tip(".open-updates")).toBe('"Update available · 2 commits"');
    await octave.screenshot("update-shortcut-hover");
    await page.evaluate("void (document.querySelector('.sidebar').style.width = '200px')");
    await shortcut.hover();
    expect(await tip(".open-updates")).toBe('"Update available · 2 commits"');
    const edge = (await page.getByRole("button", { name: /New discussion/ }).boundingBox())!;
    const last = (await settings.boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(edge.x + edge.width);
    const tipLeft = await page.evaluate<number>(`(() => {
      const button = document.querySelector(".open-updates"), tip = getComputedStyle(button, "::after");
      const width = ["width", "paddingLeft", "paddingRight"].reduce((sum, name) => sum + parseFloat(tip[name]), 0);
      return button.getBoundingClientRect().right - parseFloat(tip.right) - (tip.boxSizing === "border-box" ? parseFloat(tip.width) : width);
    })()`);
    expect(tipLeft).toBeGreaterThanOrEqual(0);
    await octave.screenshot("update-shortcut-narrow");
    await page.evaluate("void (document.querySelector('.sidebar').style.width = '246px')");
    await page.mouse.move(600, 400);
    expect(await tip(".open-updates")).toBe("none");
    await settings.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(shortcut).toBeFocused();
    expect(await tip(".open-updates")).toBe('"Update available · 2 commits"');
    await octave.screenshot("update-shortcut-focus");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("heading", { name: "Updates" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Rebuild & Restart/ })).toBeEnabled();
    expect(demo.hasStarted()).toBe(false);
    await octave.screenshot("update-shortcut-opened");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await settings.click();
    await expect(dialog.getByRole("heading", { name: "Agents" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  // The menu gets every key that the page leaves alone, also the one that an open overlay has just blocked.
  await page.keyboard.press("ControlOrMeta+n");
  const other = page.getByRole("dialog", { name: "New discussion" });
  await expect(other).toBeVisible();
  await clickMenu(octave, "Settings…");
  await page.waitForTimeout(300);
  await expect(other).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(other).toHaveCount(0);
  await clickMenu(octave, "Settings…");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Updates" }).click();
  await expect(dialog.getByText("Local main is 2 commits ahead.")).toBeVisible();
  await expect(dialog.getByRole("listitem")).toHaveText([/Use the custom select/, /Improve session titles/]);
  await expect(dialog.getByRole("img", { name: "Update available" })).toBeVisible();
  await octave.screenshot("update-available");

  await dialog.getByRole("button", { name: /Rebuild & Restart/ }).click();
  await expect(dialog.getByRole("button", { name: "Rebuilding…" })).toBeDisabled();
  await expect(dialog.getByText("Preparing dependencies…")).toBeVisible();
  expect(await canRebuild(octave)).toBe(false);
  demo.go("building");
  await expect(dialog.getByText("Building Octave…")).toBeVisible();
  await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "58");
  await expect.poll(async () => (await dialog.getByRole("region", { name: "Incoming commits" }).boundingBox())?.height ?? 0).toBeLessThan(1);
  await octave.screenshot("update-building");

  await page.keyboard.press("Escape");
  await expect(notice).toHaveText("Building Octave…");
  await expect(page.locator(".open-updates")).toHaveCount(0);
  await octave.message.fill("Still writing");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Workspace" }).locator(openNotice)).toHaveCount(1);
  await octave.screenshot("update-sidebar-building");
  demo.go("verifying");
  await expect(notice).toHaveText("Verifying the app…");
  await notice.click();
  await expect(dialog.getByText("Verifying the app…")).toBeVisible();

  demo.go("restarting");
  await expect(dialog.getByText("Restarting Octave…")).toBeVisible();
  await octave.app.close();
  const next = await lab.open("updates", { updates: { checkout: demo.checkout, revision: demo.main.slice(0, 10) } });
  const nextNotice = next.page.locator(openNotice);
  await expect(nextNotice).toHaveText("Octave is up to date");
  await expect(next.message).toHaveValue("Still writing");
  await expect(next.page.locator(".open-updates")).toHaveCount(0);
  demo.go("end");
  await next.screenshot("update-sidebar-restarted");
  await expect(nextNotice).toHaveCount(0);
  await next.page.keyboard.press("ControlOrMeta+,");
  await next.page.getByRole("button", { name: "Updates" }).click();
  await expect(next.page.getByText("Installed build matches local main.")).toBeVisible();
  await expect(next.page.getByText("Octave restarted and reconnected to your sessions.")).toBeVisible();
  await expect(next.page.getByRole("img", { name: "Update available" })).toHaveCount(0);
  await expect(next.page.getByRole("button", { name: /Rebuild & Restart/ })).toBeEnabled();
  await next.screenshot("update-current");
  await next.quit();
});

test("a slow check keeps the last result, runs the line of Review and leaves the rebuild alone", async ({ lab }) => {
  test.skip(process.platform !== "darwin", "The app menu is only on macOS");
  const demo = updateCheckout(join(lab.root, "sample-app"));
  const octave = await lab.open("updates-checking", { updates: { checkout: demo.checkout, revision: demo.main.slice(0, 10) } });
  const { page } = octave;
  await octave.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", async (event, input) => {
      if (input.type !== "update.look") return original(event, input);
      const isBroken = await new Promise(resolve => ipcMain.once("look", resolve));
      if (isBroken) throw new Error("No answer");
      return original(event, input);
    });
  });
  const release = async (isBroken = false) => {
    await expect.poll(() => octave.app.evaluate(({ ipcMain }) => ipcMain.listenerCount("look"))).toBeGreaterThan(0);
    await octave.app.evaluate(({ ipcMain }, broken) => { while (ipcMain.listenerCount("look")) ipcMain.emit("look", broken); }, isBroken);
  };
  const comeBack = () => page.evaluate('void window.dispatchEvent(new Event("focus"))');
  // Without the answer from the start, this is the first check.
  await page.reload();
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Updates" }).click();
  const status = dialog.getByRole("status").first();
  const busy = dialog.locator('.update-versions.loading-line[aria-busy="true"]');
  const rebuild = dialog.getByRole("button", { name: /Rebuild & Restart/ });
  const line = () => busy.evaluate((node: any) => {
    const { animationName, animationDuration, height, top, backgroundPositionX, backgroundImage } = node.ownerDocument.defaultView.getComputedStyle(node, "::before");
    return { animationName, animationDuration, height, top, backgroundPositionX, backgroundImage };
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(busy).toBeVisible();
  await expect(status).toContainText("Checking local main…");
  await octave.screenshot("update-first-check");
  const place = await rebuild.boundingBox();
  await release();
  await expect(status).toContainText("Installed build matches local main.");
  await expect(busy).toHaveCount(0);
  expect(await rebuild.boundingBox()).toEqual(place);
  await octave.screenshot("update-checked");

  await comeBack();
  await expect(busy).toBeVisible();
  await expect(status).toHaveText("Last check · Octave is up to dateChecking local main…");
  expect(await rebuild.boundingBox()).toEqual(place);
  const start = await line();
  expect(start).toMatchObject({ animationName: "review-loading", animationDuration: "1.5s", height: "2px", top: "-1px" });
  expect(start.backgroundImage).toContain("rgb(121, 102, 212)");
  await expect.poll(async () => (await line()).backgroundPositionX).not.toBe(start.backgroundPositionX);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await line()).toMatchObject({ animationName: "none", backgroundPositionX: "50%", height: "2px" });
  await octave.screenshot("update-refresh");
  await page.setViewportSize({ width: 760, height: 600 });
  await octave.screenshot("update-refresh-narrow");
  await page.setViewportSize({ width: 1340, height: 808 });
  await release(true);
  await expect(busy).toHaveCount(0);
  await expect(status).toContainText("Local main could not be checked.");
  expect(await rebuild.boundingBox()).toEqual(place);
  await octave.screenshot("update-check-failed");

  await comeBack();
  await expect(busy).toBeVisible();
  await rebuild.click();
  await expect(status).toContainText("Preparing dependencies…");
  await expect(busy).toHaveCount(0);
  await comeBack();
  await page.waitForTimeout(400);
  await expect(busy).toHaveCount(0);
  await expect(status).toContainText("Preparing dependencies…");
  await octave.screenshot("update-rebuild-while-checking");
  await release();
  await expect(status).toContainText("Preparing dependencies…");
  for (const step of ["building", "verifying", "restarting", "end"] as const) demo.go(step);
  await expect(dialog.getByRole("button", { name: "Rebuilding…" })).toHaveCount(0);
  await expect(busy).toBeVisible();
  await release();
  await expect(busy).toHaveCount(0);
  await octave.quit();
});

test("a failed rebuild from the menu leaves Octave open, says why, and can be tried again", async ({ lab }) => {
  test.skip(process.platform !== "darwin", "The app menu is only on macOS");
  const demo = updateCheckout(join(lab.root, "sample-app"));
  const update = join(demo.checkout, "update.mjs");
  rmSync(update);
  const octave = await lab.open("updates-failed", { updates: { checkout: demo.checkout, revision: demo.installed }, agents: { mode: "replay", recordings: join(repositoryRoot, "packages/agent-acp/recordings") } });
  const { page } = octave;
  await clickMenu(octave, "Rebuild && Restart");
  const notice = page.locator(openNotice, { hasText: "Update failed" });
  await expect(notice).toBeVisible();
  await octave.screenshot("update-sidebar-failed");

  await test.step("a pane in a small window leaves the notice in sight", async () => {
    await page.getByRole("button", { name: "Memory", exact: true }).click();
    await page.setViewportSize({ width: 900, height: 700 });
    await expect(notice).toBeInViewport({ ratio: 1 });
    await octave.screenshot("update-sidebar-small");
    await page.setViewportSize({ width: 1340, height: 808 });
  });

  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await page.keyboard.press("Escape");
  // Another page of Settings has not shown it.
  await expect(notice).toBeVisible();
  await notice.click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByText("uncommitted changes")).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: "Open log" })).toHaveCount(0);
  await octave.screenshot("update-blocked");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  // Coming back compares again, which is no new failure.
  await page.evaluate("void window.dispatchEvent(new Event(\"focus\"))");
  await page.waitForTimeout(500);
  await expect(notice).toHaveCount(0);

  demo.git("checkout", "--", ".");
  await clickMenu(octave, "Rebuild && Restart");
  await expect(page.locator(openNotice)).toHaveText("Preparing dependencies…");
  demo.go("building");
  await expect(page.locator(openNotice)).toHaveText("Building Octave…");
  await octave.screenshot("update-sidebar-usage");
  const motion = () => page.evaluate<string>("getComputedStyle(document.querySelector('.update-fold')).transitionProperty");
  expect(await motion()).toContain("grid-template-rows");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await motion()).not.toContain("grid-template-rows");
  await page.emulateMedia({ reducedMotion: null });
  for (const step of ["building", "verifying", "restarting", "end"] as const) demo.go(step);
  await expect(page.locator(openNotice)).toHaveCount(0);

  await test.step("a build that breaks has a log", async () => {
    demo.git("rm", "--quiet", "update.mjs");
    demo.commit("Break the build");
    await clickMenu(octave, "Rebuild && Restart");
    await notice.click();
    await expect(dialog.getByText("The dependencies could not be installed.")).toBeVisible();
    await octave.app.evaluate(({ shell }) => { shell.openPath = async (path) => (path.endsWith("update.log") ? "" : "Wrong file"); });
    await dialog.getByRole("button", { name: "Open log" }).click();
    await octave.screenshot("update-failed");
    await expect(dialog.getByText("There is no log")).toHaveCount(0);
  });
  await octave.quit();
});

test("an Octave that was not installed offers no rebuild", async ({ lab }) => {
  test.skip(process.platform !== "darwin", "The app menu is only on macOS");
  const octave = await lab.open("no-updates");
  await octave.page.keyboard.press("ControlOrMeta+,");
  await expect(octave.page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Storage" })).toBeVisible();
  await expect(octave.page.getByRole("button", { name: "Updates" })).toHaveCount(0);
  expect(await canRebuild(octave)).toBeUndefined();
  await octave.quit();
});
