import { claudeScenarios } from "../../tools/claude-scenarios.ts";
import { codexScenarios } from "../../tools/codex-scenarios.ts";
import type { SetupScript } from "../../apps/desktop/src/core/protocol.ts";
import { join } from "node:path";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import type { OctaveBridge, RunnerStorage } from "@octave/contracts";
import { expect, test } from "../support/lab.ts";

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
  await expect(page.getByRole("option", { name: "Default · This Mac" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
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
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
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
