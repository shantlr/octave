import { claudeScenarios } from "../../tools/claude-scenarios.ts";
import { codexScenarios } from "../../tools/codex-scenarios.ts";
import type { SetupScript } from "../../apps/desktop/src/core/protocol.ts";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { emptyBrief, type OctaveBridge, type RunnerStorage } from "@octave/contracts";
import type { Locator, Page } from "@playwright/test";
import { openHandoff } from "../support/handoff.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { choose, field } from "../support/select.ts";

/** The list of the machines, as the person reads it. */
const machines = (page: Page) => page.getByRole("listbox", { name: "Runner" }).getByRole("option");
const centers = (buttons: Locator) => buttons.evaluateAll(all => all.map(button => {
  const { y, height } = button.getBoundingClientRect();
  return Math.round(y + height / 2);
}));
const isCutOff = (name: Locator) => name.evaluate(element => element.scrollWidth > element.clientWidth);
const resize = (instance: Instance, width: number, height: number) => instance.app.evaluate(({ BrowserWindow }, [width, height]) => {
  const window = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
  window!.setMinimumSize(1, 1);
  window!.setSize(width, height);
}, [width, height] as const);

/** A project with one repository, and the runners in this order. */
async function openProject(lab: Lab, profile: string, runners: string[]) {
  const instance = await lab.open(profile);
  const path = createRepository(join(lab.root, "sample"), { "README.md": "# Sample\n" });
  await instance.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, path);
  const ids = await instance.page.evaluate(async ({ path, project, runners }) => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(project, [path]);
    for (const [index, name] of runners.entries()) await bridge.addRunner(name, `sample-${index}`);
    return (await bridge.getWorkspace()).runners!.map(({ id }) => id);
  }, { path, project: fixtureIds.octave, runners });
  return { ...instance, instance, page: instance.page, ids };
}

/** A brief that can be approved, in the Handoff of its discussion. */
async function openReadyHandoff(instance: Instance) {
  const { page } = instance;
  await page.evaluate(async ([id, brief]) => {
    await (globalThis as unknown as { octave: OctaveBridge }).octave.saveBrief(id, brief);
  }, [fixtureIds.diagnostics, { ...emptyBrief, goal: "Show which sessions run on a runner, so that someone can tell them apart from the sessions on this Mac.", acceptanceChecks: "Both kinds of sessions show it.\nIt stays when the runner is disabled." }] as const);
  // A window knows its own edits, but not those that go past it.
  await page.reload();
  await instance.row("Octave", "Agent diagnostics").click();
  await openHandoff(page);
  return page.getByRole("dialog", { name: "Handoff" });
}

/** Keeps each launch at the IPC boundary until the test answers it, so nothing starts on a machine that is not there. */
async function holdLaunches(instance: Instance) {
  await instance.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const shared = globalThis as unknown as { launches: unknown[]; answerLaunch: (answer: unknown) => void };
    shared.launches = [];
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => {
      if (input.type !== "implementation.launch") return original(event, input);
      shared.launches.push(input);
      return new Promise(resolve => { shared.answerLaunch = resolve; });
    });
  });
  return {
    sent: () => instance.app.evaluate(() => (globalThis as unknown as { launches: { runner?: string }[] }).launches.map(({ runner }) => runner)),
    answer: (answer: object) => instance.app.evaluate((_, answer) => (globalThis as unknown as { answerLaunch: (answer: unknown) => void }).answerLaunch(answer), answer),
  };
}
const preferences = (page: Page) => page.evaluate(async () => (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).runnerPreferences);
const approvals = (page: Page) => page.evaluate(async () => (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).briefWork.revisions.length);
const shoot = (target: Locator | Page, name: string) => target.screenshot({ path: `test-reports/screenshots/${name}.png`, scale: "css", animations: "disabled" });

test("Claude sandbox setup keeps Codex available and rechecks after installation", async ({ lab }) => {
  const instance = await lab.open("claude-sandbox");
  const { page } = instance;
  const id = await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("Paris VPS", "paris-dev");
    return (await bridge.getWorkspace()).runners![0]!.id;
  });
  const verified = { action: "check", result: { state: "verified" }, ms: 0 } as const;
  await instance.controlAgent({ type: "runner-script", id,
    requirements: { missing: ["bubblewrap", "socat", "ripgrep"], installer: "apt", forClaude: true },
    steps: { codex: [verified, verified], claude: [verified], system: [
      { action: "install", result: { state: "terminal" }, ms: 0 },
      { action: "read", result: { state: "closed" }, ms: 100 },
    ] } });
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Runners" }).click();
  await dialog.getByRole("button", { name: /Paris VPS/ }).click();
  await expect(dialog.getByText("Missing bubblewrap, socat, and ripgrep")).toBeVisible();
  const ready = dialog.getByText("Signed in · Subscription verified");
  await expect(ready).toHaveCount(1);
  await dialog.screenshot({ path: "test-reports/screenshots/claude-sandbox.png", scale: "css", animations: "disabled" });
  await dialog.getByRole("button", { name: "Install packages" }).click();
  await expect(ready).toHaveCount(2);
  await expect(dialog.getByText("Claude Code sandbox")).toHaveCount(0);
});

test("machine setup offers Git before agent setup and rechecks after the terminal closes", async ({ lab }) => {
  const instance = await lab.open("machine-setup");
  const { page } = instance;
  const id = await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("Paris VPS", "paris-dev");
    return (await bridge.getWorkspace()).runners![0]!.id;
  });
  const verified = { action: "check", result: { state: "verified" }, ms: 0 } as const;
  await instance.controlAgent({ type: "runner-script", id, requirements: { missing: ["git", "npm"], installer: "apt" },
    steps: { codex: [verified], claude: [verified], system: [
      { action: "install", result: { state: "terminal" }, ms: 0 },
      { action: "read", result: { state: "terminal", output: "Installing Git…" }, ms: 0 },
      { action: "read", result: { state: "closed" }, ms: 1500 },
    ] } });
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Runners" }).click();
  await dialog.getByRole("button", { name: /Paris VPS/ }).click();
  const install = dialog.getByRole("button", { name: "Install Git and npm" });
  await expect(install).toBeVisible();
  await expect(dialog.getByText("Up to date")).toHaveCount(0);
  await dialog.screenshot({ path: "test-reports/screenshots/machine-missing.png", scale: "css", animations: "disabled" });
  await install.click();
  await expect(dialog.locator(".xterm-rows")).toContainText("Installing Git");
  await dialog.screenshot({ path: "test-reports/screenshots/machine-install.png", scale: "css", animations: "disabled" });
  await expect(dialog.getByText("Signed in · Subscription verified")).toHaveCount(2);
  await expect(install).toHaveCount(0);
});

test("guided setup rechecks each provider after browser approval", async ({ lab }) => {
  const instance = await lab.open("guided-setup");
  const { page } = instance;
  await instance.app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async address => { opened.push(address); };
  });
  const opened = () => instance.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
  const link = (host: string) => `https://${host}/oauth/authorize?client_id=sample&redirect_uri=http%3A%2F%2Flocalhost%2Fcallback&state=sample`;
  const id = await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("Paris VPS", "paris-dev");
    return (await bridge.getWorkspace()).runners![0]!.id;
  });
  function script({ events, subscription }: typeof claudeScenarios.browser | typeof codexScenarios.browser, host: string): SetupScript["steps"]["codex"] {
    const [detect, install, installed, status, approval, recheck] = events;
    return [
      { action: "check", result: { state: "missing" }, ms: detect.ms },
      { action: "install", result: { state: "signed-out" }, ms: (install.ms + installed.ms + status.ms) / 5 },
      { action: "login", result: { state: "terminal" }, ms: status.ms },
      { action: "read", result: { state: "terminal", output: "Listening on http://localhost:1455\r\n\x1b[36m" + link(host).slice(0, 60) }, ms: 0 },
      { action: "read", result: { state: "terminal", output: link(host).slice(60) + "\x1b[0m\r\nWaiting for browser approval…" }, ms: 400 },
      { action: "read", result: { state: "closed" }, ms: Math.max(2000, Math.min(3000, approval.ms / 5)) },
      { action: "check", result: { state: subscription.state }, ms: recheck.ms + subscription.ms },
    ];
  }
  const claude = script(claudeScenarios.browser, "claude.ai");
  claude.splice(-1, 0, { action: "check", result: { state: "offline" }, ms: 0 });
  await instance.controlAgent({ type: "runner-script", id, steps: {
    codex: script(codexScenarios.browser, "auth.openai.com"), claude,
  } });
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Runners" }).click();
  await dialog.getByRole("button", { name: /Paris VPS/ }).click();
  for (const agent of ["Codex", "Claude Code"]) {
    const guide = dialog.getByRole("region", { name: agent + " setup" });
    await guide.getByRole("button", { name: "Sign in" }).click();
    await expect(guide.getByText("Setup terminal")).toBeVisible();
    const open = guide.getByRole("button", { name: "Open in browser" });
    await expect(guide.locator(".xterm-rows")).toContainText("client_id=sample");
    await expect(open).toHaveCount(0);
    await expect(guide.locator(".xterm-rows")).toContainText("Waiting for browser approval");
    await expect(open).toBeVisible();
    await dialog.screenshot({ path: "test-reports/screenshots/setup-" + agent.split(" ")[0] + ".png", scale: "css", animations: "disabled" });
    if (agent === "Codex") {
      expect(await opened()).toEqual([]);
      await guide.getByText("Setup terminal").click();
      await open.click();
      await expect.poll(opened).toEqual([link("auth.openai.com")]);
    } else {
      const screen = guide.locator(".xterm-screen");
      const position = { x: 30, y: (await screen.boundingBox())!.height / 4 };
      await screen.hover({ position });
      await screen.click({ position });
      await expect.poll(opened).toEqual([link("auth.openai.com"), link("claude.ai")]);
    }
    if (agent === "Claude Code") {
      await expect(guide.getByRole("status")).toContainText("Reconnecting");
      await expect(dialog.getByRole("button", { name: /Paris VPS/ })).toContainText("Reconnecting");
      await expect(dialog.getByRole("region", { name: "Codex setup" })).toContainText("Signed in");
      await dialog.screenshot({ path: "test-reports/screenshots/setup-reconnecting.png", scale: "css", animations: "disabled" });
    }
    await expect(guide.getByRole("status")).toContainText("Signed in · Subscription verified", { timeout: 10000 });
    await expect(guide.locator(".xterm")).toHaveCount(0);
    await expect(open).toHaveCount(0);
  }
  await dialog.screenshot({ path: "test-reports/screenshots/setup-signed-in.png", scale: "css", animations: "disabled" });
});

test("runner storage warns below 5 GB, offers its disks and keeps the setting when a folder does not work", async ({ lab }) => {
  const instance = await lab.open("runner-storage");
  const { page } = instance;
  const id = await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("Staging", "octave-worker-staging");
    return (await bridge.getWorkspace()).runners![0]!.id;
  });
  const GB = 1024 ** 3;
  const system = { mount: null, folder: "~/.octave-runner", free: 1.2 * GB + 1 };
  const data = { mount: "/data", folder: "/data/octave", free: 20 * GB };
  const on = (folder: string, mount: string | null, free: number | null, disks = [data, system]): RunnerStorage => ({ folder, mount, free, disks });
  const verified = { action: "check", result: { state: "verified" }, ms: 0 } as const;
  const start = (now: RunnerStorage) => instance.controlAgent({ type: "runner-script", id,
    steps: { codex: [verified], claude: [verified] },
    storage: { now, answers: {
      "/data/octave": { status: "accepted", storage: on("/data/octave", "/data", data.free) },
      "/home/sample/work": { status: "accepted", storage: on("/home/sample/work", null, system.free) },
      "/mnt/work/octave": { status: "rejected", reason: "not-mounted", detail: "/mnt/work" },
      "/srv/octave": { status: "rejected", reason: "not-writable", detail: "worker" },
    } } });
  await start(on("~/.octave-runner", null, system.free));
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Runners" }).click();
  const machine = dialog.getByRole("button", { name: /Staging/ });
  await machine.click();
  const storage = dialog.getByRole("region", { name: "Storage" });
  const warning = storage.locator(".low-space");
  const shot = async (name: string) => {
    await storage.scrollIntoViewIfNeeded();
    await dialog.screenshot({ path: `test-reports/screenshots/runner-storage-${name}.png`, scale: "css", animations: "disabled" });
  };
  await expect(storage).toContainText(/~\/\.octave-runner · 1[.,]2 GB free/);
  await expect(warning).toHaveText(/^Only 1[.,]2 GB left on this disk\. \/data has 20 GB free\.$/);
  await expect(warning).toHaveCSS("background-color", "rgb(255, 243, 229)");
  await shot("low");

  const change = storage.getByRole("button", { name: "Change" });
  const use = storage.getByRole("button", { name: "Use this folder" });
  await change.click();
  await expect(warning).toHaveCount(0);
  const row = (name: RegExp) => storage.getByRole("radio", { name });
  await expect(storage.getByRole("radio")).toHaveCount(3);
  await expect(row(/^\/data/)).toBeChecked();
  await expect(storage.locator(".disk").first()).toHaveCSS("padding", "12px");
  await expect(storage.locator(".disk").nth(1)).toContainText(/System disk~\/\.octave-runner1[.,]2 GB free/);
  await shot("disks");
  await row(/Other folder/).check();
  const path = storage.getByRole("textbox", { name: "Folder on Staging" });
  await expect(path).toBeFocused();
  await expect(path).toHaveCSS("padding", "9px");
  await path.fill("work/octave");
  await use.click();
  await expect(storage.getByRole("status")).toHaveText("Enter a full path, such as /mnt/work/octave.");
  await path.fill("/mnt/work/octave");
  await use.click();
  await expect(storage.getByRole("status")).toHaveText("/mnt/work is not mounted on Staging. Mount the disk, then try again.");
  await shot("problem");
  await path.fill("/srv/octave");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(storage.getByRole("status")).toContainText("worker cannot write to /srv/octave");
  await expect(path).toHaveValue("/srv/octave");
  const saved = () => page.evaluate(async () => (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).runners![0]!.storage);
  expect(await saved()).toBeUndefined();
  await storage.getByRole("button", { name: "Cancel" }).click();
  await expect(warning).toBeVisible();
  await expect(change).toBeVisible();

  await change.click();
  await use.click();
  await expect(storage.getByRole("status")).toHaveText("New sessions on Staging use /data/octave.");
  await expect(storage).toContainText("/data/octave · 20 GB free");
  await expect(warning).toHaveCount(0);
  expect(await saved()).toBe("/data/octave");
  await shot("saved");
  await change.click();
  await expect(row(/^\/data/)).toBeChecked();
  await row(/Other folder/).check();
  await path.fill("/home/sample/work");
  await use.click();
  await expect(storage.getByRole("status")).toHaveText("New sessions on Staging use /home/sample/work, on the system disk.");
  await change.click();
  await expect(row(/Other folder/)).toBeChecked();
  await expect(path).toHaveValue("/home/sample/work");

  // Exactly 5 GB is enough, and nothing is named that has no more space.
  const again = async (now: RunnerStorage) => {
    await machine.click();
    await start(now);
    await machine.click();
    await expect(storage).toContainText(now.free === null ? "Not available" : "free");
  };
  await again(on("~/.octave-runner", null, 5 * GB, [{ ...system, free: 5 * GB }]));
  await expect(storage).toContainText("5 GB free");
  await expect(warning).toHaveCount(0);
  await again(on("~/.octave-runner", null, 5 * GB - 1, [{ ...system, free: 5 * GB - 1 }, { ...data, free: GB }]));
  await expect(warning).toHaveText(/^Only 4[.,]9 GB left on this disk\.$/);
  await again(on("/data/octave", "/data", null, [system]));
  await expect(warning).toContainText("/data/octave is not available. Check that its disk is mounted.");
  await shot("missing");
});

test("runner settings keep disabled hosts and show the add form", async ({ lab }) => {
  const { page } = await lab.open("runners");
  await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("Paris VPS", "paris-dev");
    const id = (await bridge.getWorkspace()).runners![0]!.id;
    await bridge.enableRunner(id, false);
  });
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Runners" }).click();
  const machine = dialog.getByRole("button", { name: /Paris VPS/ });
  await expect(machine).toContainText("Disabled");
  await machine.click();
  await expect(dialog.getByRole("switch", { name: "Enabled" })).not.toBeChecked();
  await dialog.screenshot({ path: "test-reports/screenshots/runners-disabled.png", scale: "css", animations: "disabled" });
  await dialog.getByRole("button", { name: /Add runner/ }).click();
  await dialog.getByLabel("Display name").fill("Build VPS");
  await dialog.getByLabel("SSH host").fill("build-box");
  await dialog.screenshot({ path: "test-reports/screenshots/runners-add.png", scale: "css", animations: "disabled" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog.getByLabel("SSH host")).toHaveCount(0);
});

test("runner defaults, project inheritance and launch choices stay independent", async ({ lab }) => {
  const { page } = await lab.open("choices");
  await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("Paris VPS", "paris-dev");
    await bridge.addRunner("Build VPS", "build-box");
  });
  const field = (name: string) => page.getByRole("combobox", { name, exact: true });
  const choose = async (label: string, value: string) => {
    await field(label).click();
    await page.getByRole("option", { name: value, exact: true }).click();
    await expect(field(label)).toContainText(value);
  };
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Agents", exact: true }).click();
  await choose("Implementation runner", "Paris VPS");
  await expect(field("Discussion runner")).toContainText("This Mac");
  await page.locator("dialog").screenshot({ path: "test-reports/screenshots/runners-defaults.png", scale: "css" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  await page.getByRole("button", { name: "Octave menu", exact: true }).click();
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await choose("Discussion runner", "Build VPS");
  await expect(field("Implementation runner")).toContainText("Global default · Paris VPS");
  await page.getByRole("form", { name: "Project settings" }).screenshot({ path: "test-reports/screenshots/runners-project.png", scale: "css" });
  await choose("Discussion runner", "Global default · This Mac");
  await page.locator(".new-discussion").click();
  const draft = page.getByLabel("First message");
  await draft.fill("Keep these words");
  const shortcut = "ControlOrMeta+Shift+E";
  await page.keyboard.press(shortcut);
  await expect(field("Runner")).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: "test-reports/screenshots/runners-picker.png", scale: "css", animations: "disabled" });
  await page.keyboard.press(shortcut);
  await expect(field("Runner")).toHaveAttribute("aria-expanded", "false");
  await expect(draft).toHaveValue("Keep these words");
  await page.keyboard.press(shortcut);
  await expect(machines(page)).toHaveText(["This Mac Default", "Paris VPS", "Build VPS"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(field("Runner")).toContainText("Paris VPS");
  await expect(draft).toHaveValue("Keep these words");
  await expect(page.getByText(/Remote discussions need one Git repository/)).toBeVisible();
  await page.locator(".discussion-start").screenshot({ path: "test-reports/screenshots/runners-no-repo.png", scale: "css" });
  await page.getByRole("button", { name: "Implementation", exact: true }).click();
  await expect(field("Runner")).toContainText("Paris VPS");
  await expect(page.getByText(/Setup, edits and tests run there/)).toBeVisible();
  await page.locator(".discussion-start").screenshot({ path: "test-reports/screenshots/runners-implementation.png", scale: "css", animations: "disabled" });
  await page.keyboard.press(shortcut);
  await expect(machines(page)).toHaveText(["This Mac", "Paris VPS Default", "Build VPS"]);
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(field("Runner")).toContainText("This Mac");
});

test("Handoff offers an independent implementation runner", async ({ lab }) => {
  const instance = await lab.open("handoff-runner");
  const { page } = instance;
  const path = createRepository(join(lab.root, "sample"), { "README.md": "# Sample\n" });
  await instance.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, path);
  await page.evaluate(async ({ path, project }) => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.review.chooseRepository();
    await bridge.review.saveRepositories(project, [path]);
  }, { path, project: fixtureIds.octave });
  await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("Paris VPS", "paris-dev");
    const id = (await bridge.getWorkspace()).runners![0]!.id;
    await bridge.preferRunner({ mode: "implementation", runner: id, projectId: null });
  });
  await instance.row("Octave", "Agent diagnostics").click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Discussion menu").click();
  await button("Decisions & brief history").click();
  await button("Edit brief").click();
  await page.getByRole("textbox", { name: "Goal" }).fill("Improve search results");
  await button("Approve & implement").click();
  const launch = page.getByRole("dialog", { name: "Implement now" });
  const picker = launch.getByRole("combobox", { name: "Runner" });
  await expect(picker).toContainText("Paris VPS");
  await expect(launch.getByText("Start from", { exact: true })).toBeVisible();
  await expect(launch.getByRole("button", { name: /Setup command/ })).toBeVisible();
  await expect(launch.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
  await launch.screenshot({ path: "test-reports/screenshots/runners-handoff.png", scale: "css", animations: "disabled" });
  await picker.click();
  await expect(machines(page)).toHaveText(["This Mac", "Paris VPS Default"]);
  await shoot(page, "runners-implement-now-list");
  await page.getByRole("option", { name: "This Mac" }).click();
  await expect(picker).toContainText("This Mac");
  await page.keyboard.press("Escape");
  await page.locator(".new-discussion").click();
  const discussion = page.getByRole("dialog", { name: "New discussion" });
  await discussion.getByLabel("First message").fill("Explain the sample project");
  await discussion.getByRole("combobox", { name: "Runner" }).click();
  await page.getByRole("option", { name: "Paris VPS" }).click();
  await expect(discussion.getByText(/Brief and Studio edits sync/)).toBeVisible();
  await expect(discussion.getByRole("button", { name: "Create and send" })).toBeEnabled();
  await discussion.screenshot({ path: "test-reports/screenshots/runners-brainstorm.png", scale: "css", animations: "disabled" });
});

test("a message whose attachment could not reach the runner names the file and can be sent again", async ({ lab }) => {
  const path = ".octave/attachments/00000000-0000-4000-8000-000000000001/seat-map.png";
  const text = `Look at this screen\nAttachment: ${JSON.stringify(path)}`;
  const options = { scenario: "busy-workspace" } as const;
  let octave = await lab.open("undelivered", options);
  await octave.page.evaluate(async ({ projectId, text }) => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    const { catalog } = await bridge.getWorkspace();
    const backend = catalog.backends.find(({ availability }) => availability.status === "available")!;
    const created = await bridge.createDiscussion("undelivered", projectId, "Seat map");
    if (created.status !== "accepted") throw new Error("Not created");
    const sent = await bridge.submitMessage("undelivered", "undelivered-message", text, { backendId: backend.id, modelId: null, thinkingId: null });
    if (sent.status !== "accepted") throw new Error(JSON.stringify(sent));
  }, { projectId: fixtureIds.octave, text });
  for (const [reason, words] of [
    ["missing", "“seat-map.png” is no longer on this Mac, so nothing was sent. Attach it again."],
    ["full", "The runner has no room for “seat-map.png”, so nothing was sent. Free up space there and send again."],
    ["refused", "The runner could not save “seat-map.png”, so nothing was sent. Check its disk and send again."],
  ] as const) {
    await octave.quit();
    const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"));
    database.prepare("UPDATE runs SET status = 'failed', failure = 'attachment-undelivered', undelivered = ? WHERE discussion_id = 'undelivered'").run(JSON.stringify({ name: "seat-map.png", reason }));
    database.close();
    octave = await lab.open("undelivered", options);
    await octave.openRow("Octave", "Seat map");
    await expect(octave.page.getByText(words)).toBeVisible();
    await expect(octave.page.getByText("Look at this screen")).toBeVisible();
    await expect(octave.page.getByRole("button", { name: "Send again" })).toBeVisible();
    await octave.page.screenshot({ path: `test-reports/screenshots/undelivered-${reason}.png`, scale: "css", animations: "disabled" });
  }
  await octave.page.getByRole("button", { name: "Send again" }).click();
  await expect(octave.page.getByText("Look at this screen")).toHaveCount(2);
});

test("Handoff starts on the runner shown and changes no default", async ({ lab }) => {
  const { instance, page, ids } = await openProject(lab, "handoff-choice", ["data-box", "build-vps"]);
  const [dataBox, buildVps] = ids as [string, string];
  await page.evaluate(async ([runner, project]) => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.preferRunner({ mode: "implementation", runner, projectId: null });
    await bridge.preferRunner({ mode: "implementation", runner: "local", projectId: project });
    await bridge.enableRunner(runner, false);
  }, [buildVps, fixtureIds.octave] as const);
  const handoff = await openReadyHandoff(instance);
  const picker = field(page, "Runner");
  const start = handoff.getByRole("button", { name: "Approve & start" });
  const note = handoff.getByText("The runner receives the selected commit and its history. Setup, edits and tests run there.");
  await expect(start).toBeEnabled();
  await expect(picker.locator("span")).toHaveText("This Mac");
  await expect(picker).toHaveAttribute("title", /^Runner: This Mac \(/);
  await expect(note).toHaveCount(0);
  await shoot(handoff, "handoff-runner-local");

  await page.keyboard.press("ControlOrMeta+Shift+E");
  await expect(picker).toHaveAttribute("aria-expanded", "true");
  await expect(machines(page)).toHaveText(["This Mac Default", "data-box", "build-vps"]);
  await expect(page.getByRole("option", { name: "build-vps" })).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("listbox", { name: "Runner" })).toBeInViewport({ ratio: 1 });
  await shoot(page, "handoff-runner-list");
  // The disabled one cannot be reached.
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(picker.locator("span")).toHaveText("data-box");
  await expect(picker).toBeFocused();
  await expect(note).toBeVisible();
  await shoot(handoff, "handoff-runner-remote");

  const before = await preferences(page);
  const launches = await holdLaunches(instance);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(launches.sent).toEqual([dataBox]);
  await expect(picker).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Shift+E");
  await expect(picker).toHaveAttribute("aria-expanded", "false");
  await shoot(handoff, "handoff-runner-starting");
  await launches.answer({ status: "rejected", reason: "runner-unavailable" });
  await expect(handoff.getByText("This runner is unavailable. Check Settings or choose another runner.")).toBeVisible();
  await expect(picker.locator("span")).toHaveText("data-box");
  await expect(picker).toBeEnabled();
  await shoot(handoff, "handoff-runner-failed");
  await handoff.getByRole("button", { name: "Start implementation" }).click();
  await expect.poll(launches.sent).toEqual([dataBox, dataBox]);
  await launches.answer({ status: "rejected", reason: "runner-unavailable" });
  await expect(picker).toBeEnabled();
  await choose(page, "Runner", { value: "local" });
  await handoff.getByRole("button", { name: "Start implementation" }).click();
  await expect.poll(launches.sent).toEqual([dataBox, dataBox, "local"]);
  expect(await preferences(page)).toEqual(before);
});

test("Handoff asks for another runner while the default one is disabled, before it approves", async ({ lab }) => {
  const { instance, page, ids } = await openProject(lab, "handoff-disabled", ["Machine for long integration runs", "build-vps"]);
  await page.evaluate(async runner => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.preferRunner({ mode: "implementation", runner, projectId: null });
    await bridge.enableRunner(runner, false);
  }, ids[0]!);
  const handoff = await openReadyHandoff(instance);
  const picker = field(page, "Runner");
  const start = handoff.getByRole("button", { name: "Approve & start" });
  const problem = handoff.getByText("This runner is disabled. Choose another runner.");
  await expect(picker).toContainText("Machine for long");
  await expect(problem).toBeVisible();
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription("This runner is disabled. Choose another runner.");
  await shoot(handoff, "handoff-runner-disabled");
  await page.keyboard.press("ControlOrMeta+Enter");
  expect(await approvals(page)).toBe(0);

  // Everything of one line stays on it, and a narrow window breaks lines instead of cutting off the picker.
  const row = handoff.getByRole("region", { name: "Implementation settings" }).locator("button:visible");
  expect(new Set(await centers(row)).size).toBe(1);
  expect(await isCutOff(picker.locator("span"))).toBe(true);
  await resize(instance, 380, 640);
  const footer = handoff.locator("footer");
  await expect.poll(() => footer.evaluate(element => element.clientWidth)).toBeLessThan(380);
  expect(await footer.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(picker).toBeInViewport({ ratio: 1 });
  await shoot(page, "handoff-runner-narrow");
  await picker.click();
  await expect(page.getByRole("listbox", { name: "Runner" })).toBeInViewport({ ratio: 1 });
  await expect(machines(page)).toHaveText(["This Mac", "Machine for long integration runs Default", "build-vps"]);
  await shoot(page, "handoff-runner-narrow-list");
  await page.getByRole("option", { name: "build-vps" }).click();
  await expect(problem).toHaveCount(0);
  await expect(start).toBeEnabled();
});

test("the runner chosen in Handoff stays when Implement now asks for the rest", async ({ lab }) => {
  const instance = await lab.open("handoff-missing");
  const { page } = instance;
  await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("data-box", "sample-0");
  });
  const handoff = await openReadyHandoff(instance);
  await choose(page, "Runner", "data-box");
  await handoff.getByRole("button", { name: "Approve & configure" }).click();
  const launch = page.getByRole("dialog", { name: "Implement now" });
  await expect(field(launch, "Runner")).toHaveText("data-box");
  await field(launch, "Runner").click();
  await expect(machines(page)).toHaveText(["This Mac Default", "data-box"]);
  await page.getByRole("option", { name: "This Mac" }).click();
  await expect(field(launch, "Runner")).toHaveText("This Mac");
});

test("New Discussion names This Mac and shortens a long model name", async ({ lab }) => {
  const { instance, page } = await openProject(lab, "discussion-names", ["Machine for long integration runs"]);
  await page.locator(".new-discussion").click();
  const dialog = page.locator(".discussion-start");
  await dialog.getByRole("button", { name: /^O?\s*Octave/ }).click();
  const picker = field(page, "Runner");
  const name = picker.locator("span");
  const model = field(page, "Model").locator("span").first();
  const footer = dialog.locator("footer");
  /** Stands in for a model of an agent with a long name. */
  const rename = (words: string) => model.evaluate((element, words) => { element.textContent = words; }, words);
  const usual = (await model.textContent())!;
  const heights = new Set<number>();
  for (const mode of ["Discussion", "Implementation"]) {
    await rename(usual);
    await resize(instance, 1280, 840);
    await dialog.getByRole("button", { name: mode, exact: true }).click();
    if (mode === "Implementation") await expect(field(page, "Starting branch")).toHaveText("main");
    await expect(name).toBeVisible();
    await expect(picker).toHaveText(/^This Mac/);
    expect(await isCutOff(name)).toBe(false);
    // An ordinary name of a model fits beside it.
    expect(await isCutOff(model)).toBe(false);
    await shoot(dialog, `new-${mode.toLowerCase()}-this-mac`);
    heights.add(await footer.evaluate(element => element.offsetHeight));
    await rename("Luna extended context preview with a very long name");
    expect(await isCutOff(model)).toBe(true);
    expect(await isCutOff(name)).toBe(false);
    expect(new Set(await centers(footer.locator("button:visible"))).size).toBe(1);
    expect(await footer.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await shoot(dialog, `new-${mode.toLowerCase()}-long-model`);
    // Also beside a long name of a runner, which gives way as well.
    await choose(page, "Runner", "Machine for long integration runs");
    await rename("Luna extended context preview with a very long name");
    expect((await model.boundingBox())!.width).toBeGreaterThan(30);
    expect(new Set(await centers(footer.locator("button:visible"))).size).toBe(1);
    expect(await footer.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await shoot(dialog, `new-${mode.toLowerCase()}-long-names`);
    await choose(page, "Runner", { value: "local" });
    await resize(instance, 480, 700);
    await expect(name).toBeHidden();
    await expect(picker).toHaveAttribute("title", /^Runner: This Mac \(/);
    await shoot(page, `new-${mode.toLowerCase()}-narrow`);
  }
  // The modes share one height, with or without the hint on the button.
  expect(heights.size).toBe(1);
});
