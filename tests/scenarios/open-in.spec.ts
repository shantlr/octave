import { mkdirSync, renameSync } from "node:fs";
import { defaultDelivery } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { git, write } from "../../packages/core/test/support/repository.ts";
import { createEditors } from "../support/editors.ts";
import { expect, test as base, type Instance, type Lab } from "../support/lab.ts";
import { choose, field } from "../support/select.ts";
import { StandInAgents } from "../support/stand-ins.ts";
import { addRepositories, createShop, implement, type Bridges } from "../support/terminal.ts";
import { expectNear } from "../support/near.ts";

/** The editors are empty apps, and a script in place of the system writes down what would have opened. */
const test = base.extend<{ agents: StandInAgents }>({
  agents: async ({}, use) => {
    const agents = await new StandInAgents().open();
    try {
      await use(agents);
    } finally {
      await agents.close();
    }
  },
});
test.skip(process.platform !== "darwin", "Octave finds editors on macOS only");

/** Until then, Octave takes another click for the same request. */
const startTime = 3200;
const button = ({ page }: Instance, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const project = ({ page }: Instance, name: string) => page.getByRole("navigation", { name: "Workspace" }).getByRole("region", { name, exact: true });
const problem = (octave: Instance, name = "Octave") => project(octave, name).locator(".folder-problem");

async function open(lab: Lab, profile: string, { installed = ["Visual Studio Code", "Zed"], names = ["shop"], agents }: { installed?: Parameters<ReturnType<typeof createEditors>["install"]>[0][]; names?: string[]; agents?: StandInAgents } = {}) {
  const editors = createEditors(lab.root, ...installed);
  const octave = await lab.open(profile, { editors: editors.settings, ...(agents && { agents: agents.access }) });
  const problems: string[] = [];
  octave.page.on("pageerror", ({ message }) => problems.push(message));
  await resize(octave, 1440);
  await button(octave, "Stop").click();
  const roots = await Promise.all(names.map((name) => createShop(lab, name)));
  if (roots.length > 0) await addRepositories(octave, ...roots);
  return { octave, page: octave.page, editors, roots, problems };
}

async function resize({ app, page }: Instance, width: number, height = 900) {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.setContentSize(size[0]!, size[1]!), [width, height]);
  await expect.poll(() => page.evaluate<number>("innerWidth")).toBe(width);
}

async function openMenu(octave: Instance, name = "Octave") {
  await project(octave, name).locator(".project-heading").hover();
  await button(octave, `${name} menu`).click();
}

/** As when the person comes back from another app. */
const comeBack = ({ page }: Instance) => page.evaluate("dispatchEvent(new Event('focus'))");

async function showSetting(octave: Instance) {
  await octave.page.locator(".open-settings").click();
  await octave.page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Projects", exact: true }).click();
}

test("the menu of a project opens its repositories in the editor from the settings", async ({ lab }) => {
  const { octave, page, editors, roots, problems } = await open(lab, "open-in-menu");
  const [shop] = roots;
  const setting = field(page, "Open folders in");

  await test.step("one repository opens in VS Code without a choice", async () => {
    await openMenu(octave);
    await expect(button(octave, "Open in VS Code")).toBeVisible();
    await octave.screenshot("menu-one-repository");
    await button(octave, "Open in VS Code").click();
    await expect.poll(editors.opened).toEqual([["-a", editors.appOf("Visual Studio Code"), shop]]);
    await expect(button(octave, "Open in VS Code")).toBeHidden();
    await expect(problem(octave)).toHaveCount(0);
  });

  await test.step("a project without a repository says what is missing, also to the keyboard", async () => {
    await openMenu(octave, "OES");
    const item = button(octave, "Open in VS Code");
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAttribute("title", "Add a repository in Project settings first");
    await octave.screenshot("menu-no-repository");
    await item.click({ force: true });
    await expect(item).toBeVisible();
    await page.keyboard.press("Escape");
    expect(editors.opened()).toHaveLength(1);
  });

  await test.step("the setting offers installed editors, and a choice shows everywhere at once", async () => {
    await showSetting(octave);
    await expect(setting).toHaveText("VS Code");
    await setting.click();
    await expect(page.getByRole("option")).toHaveText(["VS Code", "Zed"]);
    await octave.screenshot("setting-open");
    await page.keyboard.press("Escape");
    editors.install("WebStorm");
    await comeBack(octave);
    await setting.click();
    await expect(page.getByRole("option")).toHaveText(["VS Code", "Zed", "WebStorm"]);
    // With the keys alone.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(setting).toHaveText("Zed");
    await expect(page.getByText("Project menus and implementations show “Open in Zed”.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
  });

  await test.step("the choice and the keyboard survive a restart", async () => {
    await octave.quit();
    const next = await lab.open("open-in-menu", { editors: editors.settings });
    await button(next, "Octave menu").focus();
    await next.page.keyboard.press("Enter");
    const item = button(next, "Open in Zed");
    await expect(item).toBeVisible();
    for (let step = 0; step < 6; step += 1) await next.page.keyboard.press("Tab");
    await expect(item).toBeFocused();
    await next.page.keyboard.press("Enter");
    await expect.poll(() => editors.opened().at(-1)).toEqual(["-a", editors.appOf("Zed"), shop]);
    await next.quit();
  });
  expect(problems).toEqual([]);
});

test("several repositories are listed, and each opens only its own folder", async ({ lab }) => {
  const { octave, page, editors, roots } = await open(lab, "open-in-several", { names: ["web", "api"] });
  await openMenu(octave);
  const group = page.getByRole("group", { name: "Open in VS Code" });
  await expect(group.getByRole("button")).toHaveCount(2);
  await expect(group.getByRole("button", { name: /^api/ })).toContainText("/api");
  await octave.screenshot("menu-several-repositories");
  await group.getByRole("button", { name: /^api/ }).click();
  await expect.poll(editors.opened).toEqual([["-a", editors.appOf("Visual Studio Code"), roots[1]]]);
  await octave.quit();
});

test("a problem stays below the project until it is dismissed, and leads on", async ({ lab }) => {
  const { octave, page, editors, roots } = await open(lab, "open-in-problems");
  const start = async (editor = "VS Code") => {
    await openMenu(octave);
    await button(octave, `Open in ${editor}`).click();
  };

  await test.step("an editor that does not start can be tried again", async () => {
    editors.setFailing(true);
    await start();
    await expect(problem(octave)).toContainText("VS Code did not open. Start it once by itself, then try again.");
    await octave.screenshot("menu-problem-failed");
    editors.setFailing(false);
    await button(octave, "Try again").click();
    await expect(problem(octave)).toHaveCount(0);
    await expect(button(octave, "Octave menu")).toBeFocused();
    expect(editors.opened()).toHaveLength(1);
  });

  await test.step("a missing folder is named and leads to the settings of the project", async () => {
    renameSync(roots[0]!, `${roots[0]}-away`);
    await page.waitForTimeout(startTime);
    await start();
    await expect(problem(octave)).toContainText("/shop is not there any more. Nothing was opened.");
    await octave.screenshot("menu-problem-folder");
    await problem(octave).getByRole("button", { name: "Dismiss" }).click();
    await expect(problem(octave)).toHaveCount(0);

    await start();
    await expect(problem(octave)).toBeVisible();
    // The click that dismisses it still does what it was meant to.
    await octave.openRow("Octave", "Agent diagnostics");
    await expect(problem(octave)).toHaveCount(0);
    await expect(octave.row("Octave", "Agent diagnostics")).toHaveAttribute("aria-current", "true");

    await start();
    await button(octave, "Project settings").click();
    await expect(page.locator(".project-page")).toBeVisible();
    renameSync(`${roots[0]}-away`, roots[0]!);
  });

  await test.step("a chosen editor that is gone is not replaced, and leads to the setting", async () => {
    await showSetting(octave);
    await choose(page, "Open folders in", "Zed");
    await expect(field(page, "Open folders in")).toHaveText("Zed");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    editors.remove("Zed");
    const before = editors.opened().length;
    await start("Zed");
    await expect(problem(octave)).toContainText("Zed is not installed any more. Nothing was opened.");
    await octave.screenshot("menu-problem-editor");
    expect(editors.opened()).toHaveLength(before);
    await button(octave, "Choose another editor").click();
    await expect(field(page, "Open folders in")).toHaveText("Zed (not installed)");
    await octave.screenshot("setting-editor-gone");
    await choose(page, "Open folders in", "VS Code");
    await page.keyboard.press("Escape");
    await start();
    await expect.poll(() => editors.opened().length).toBe(before + 1);
  });
  await octave.quit();
});

test("without an editor, the setting and the actions say so until one is installed", async ({ lab }) => {
  const { octave, page, editors } = await open(lab, "open-in-none", { installed: [] });
  await openMenu(octave);
  await expect(button(octave, "Open in an editor")).toHaveAttribute("title", "No supported editor is installed");
  await page.keyboard.press("Escape");
  await showSetting(octave);
  await expect(field(page, "Open folders in")).toBeDisabled();
  await expect(page.getByText("No supported editor is installed, such as VS Code, Cursor or Zed.")).toBeVisible();
  await octave.screenshot("setting-no-editor");
  editors.install("Cursor");
  await comeBack(octave);
  await expect(field(page, "Open folders in")).toHaveText("Cursor");
  await octave.quit();
});

test("an implementation opens its own worktree, also while its agent works", async ({ lab, agents }) => {
  test.setTimeout(120_000);
  const { octave, page, editors, roots, problems } = await open(lab, "open-in-worktree", { agents });
  await page.evaluate(async (delivery) => {
    const { octave: bridge } = globalThis as unknown as Bridges;
    await bridge.completion.saveDelivery((await bridge.getWorkspace()).repositories[0]!.id, delivery);
  }, { ...defaultDelivery, mode: "local" as const, method: "merge" as const });
  let folder = "";
  const commit = (file: string) => (checkout: string) => {
    folder = checkout;
    write(checkout, { [file]: "export const price = 1;\n" });
    git(checkout, "add", "--all");
    git(checkout, "commit", "--quiet", "--message", file);
  };
  await octave.openRow("Octave", "Agent diagnostics");
  const action = page.locator("header .open-code");
  await expect(page.locator("header .pane-buttons")).toBeVisible();
  await expect(action).toHaveCount(0);
  await implement(octave, agents, "Show the price", commit("price.ts"));
  const message = page.locator(".worktree-problem");
  const starts = () => editors.opened().length;

  await test.step("it stands left of the panes, and opens the worktree while the agent works", async () => {
    await expect(action).toHaveText("Open in VS Code");
    await expect(action).toHaveAccessibleName("Open worktree in VS Code");
    await octave.screenshot("worktree-button");
    await octave.message.fill("Now show the tax");
    await octave.message.press("Meta+Enter");
    const claude = await agents.claude("Now show the tax");
    const next = await claude.message(1);
    claude.takes(next);
    claude.init();
    claude.says("I am looking at the tax.");
    await expect(button(octave, "Stop")).toBeVisible();
    await action.dblclick();
    await expect.poll(editors.opened).toEqual([["-a", editors.appOf("Visual Studio Code"), folder]]);
    expect(folder).not.toBe(roots[0]);
    await expect(button(octave, "Stop")).toBeVisible();
    claude.result([next], 100);
    claude.idle();
    await expect(button(octave, "Stop")).toBeHidden();
    expect(starts()).toBe(1);
  });

  await test.step("a problem opens right under the button, also with the keyboard", async () => {
    await page.waitForTimeout(startTime);
    editors.setFailing(true);
    await action.focus();
    await page.keyboard.press("Enter");
    await expect(message).toContainText("VS Code did not open. Start it once by itself, then try again.");
    const [above, below] = [await action.boundingBox(), await message.boundingBox()];
    expectNear(below!.x, above!.x);
    expect(below!.y).toBeGreaterThanOrEqual(above!.y + above!.height);
    expect(below!.y).toBeLessThan(above!.y + above!.height + 24);
    await octave.screenshot("worktree-problem-failed");
    editors.setFailing(false);
    await page.keyboard.press("Tab");
    await expect(button(octave, "Try again")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(message).toBeHidden();
    await expect(action).toBeFocused();
    expect(starts()).toBe(2);
  });

  await test.step("a missing editor leads to the setting, and a new choice shows at once", async () => {
    editors.remove("Visual Studio Code");
    await showSetting(octave);
    // Octave uses it already as the only one. Taking it makes it a choice, which stays when another one comes.
    await expect(field(page, "Open folders in")).toHaveText("Zed");
    await choose(page, "Open folders in", "Zed");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(action).toHaveText("Open in Zed");
    editors.remove("Zed");
    editors.install("Visual Studio Code");
    await action.click();
    await expect(message).toContainText("Zed is not installed any more. Nothing was opened.");
    await expect(action).toHaveText("Open in Zed");
    await octave.screenshot("worktree-problem-editor");
    // Anywhere else.
    await octave.message.click();
    await expect(message).toBeHidden();
    await action.click();
    await message.getByRole("button", { name: "Choose another editor" }).click();
    await choose(page, "Open folders in", "VS Code");
    await page.keyboard.press("Escape");
    await expect(action).toHaveText("Open in VS Code");
  });

  await test.step("another folder in its place does not open", async () => {
    renameSync(folder, `${folder}-away`);
    mkdirSync(folder);
    await page.waitForTimeout(startTime);
    await action.click();
    await expect(message).toBeVisible();
    await expect(message).toContainText("The worktree of this implementation is missing or is not the expected one. Nothing was opened.");
    await octave.screenshot("worktree-problem-folder");
    await message.getByRole("button", { name: "Dismiss" }).click();
    await expect(message).toBeHidden();
    renameSync(folder, `${folder}-other`);
    renameSync(`${folder}-away`, folder);
  });

  await test.step("a narrow window has only the icon, and the tooltip names the action and the editor", async () => {
    for (const width of [1000, 760]) {
      await resize(octave, width);
      await expect(action.locator("span")).toBeHidden();
      await expect(action.locator("svg")).toBeInViewport({ ratio: 1 });
      expect(await page.locator(".conversation > header").evaluate((header) => header.scrollWidth - header.clientWidth)).toBeLessThanOrEqual(0);
      await action.hover();
      expect(await action.evaluate((element) => (globalThis as unknown as { getComputedStyle: (one: unknown, part: string) => { content: string } }).getComputedStyle(element, "::after").content)).toBe('"Open worktree in VS Code"');
      await octave.screenshot(`worktree-narrow-${width}`);
    }
    await resize(octave, 1440);
  });

  const completion = page.getByRole("main").getByRole("region", { name: "Completion" });
  await test.step("a worktree that is kept after the merge still opens", async () => {
    await button(octave, "Review").click();
    await page.getByRole("checkbox", { name: "Remove the worktree after a merge" }).uncheck();
    await button(octave, "Merge into main").click();
    await expect(completion).toContainText("Merged into main");
    await page.waitForTimeout(startTime);
    const before = starts();
    await action.click();
    await expect.poll(starts).toBe(before + 1);
    expect(editors.opened().at(-1)!.at(-1)).toBe(folder);
  });

  await test.step("after it was removed, the button says so and does nothing", async () => {
    await button(octave, "Remove worktree").first().click();
    await expect(action).toHaveAttribute("aria-disabled", "true");
    await expect(action).toHaveAttribute("data-tip", "The worktree was removed after the merge");
    const before = starts();
    await action.hover();
    await octave.screenshot("worktree-removed");
    await action.click({ force: true });
    await expect(message).toBeHidden();
    expect(starts()).toBe(before);
  });
  expect(problems).toEqual([]);
  await octave.quit();
});

test("a discussion without an implementation has no worktree to open", async ({ lab }) => {
  const { octave, page, editors } = await open(lab, "open-in-refused");
  // A page that asks for the worktree of a discussion gets nothing, although the project has a folder.
  const result = await page.evaluate(async (discussionId) => {
    const { octave: bridge } = globalThis as unknown as Bridges;
    const { repositories } = await bridge.getWorkspace();
    return bridge.editors.open({ type: "worktree", discussionId, repositoryId: repositories[0]!.id }, "vscode");
  }, fixtureIds.diagnostics);
  expect(result).toMatchObject({ status: "refused", reason: "worktree-unavailable" });
  expect(editors.opened()).toEqual([]);
  await octave.quit();
});
