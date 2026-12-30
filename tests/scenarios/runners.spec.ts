import { claudeScenarios } from "../../tools/claude-scenarios.ts";
import { codexScenarios } from "../../tools/codex-scenarios.ts";
import type { SetupScript } from "../../apps/desktop/src/core/protocol.ts";
import { join } from "node:path";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import type { OctaveBridge } from "@octave/contracts";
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
