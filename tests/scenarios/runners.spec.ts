import { claudeScenarios } from "../../tools/claude-scenarios.ts";
import { codexScenarios } from "../../tools/codex-scenarios.ts";
import type { SetupScript } from "../../apps/desktop/src/core/protocol.ts";
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureIds } from "@octave/core/scenarios";
import { createRepository } from "../../packages/core/test/support/repository.ts";
import { buildPackages, emptyBrief, type OctaveBridge, type RunnerPackage, type RunnerStorage } from "@octave/contracts";
import type { Locator, Page } from "@playwright/test";
import { openHandoff } from "../support/handoff.ts";
import { expect, test, type Instance, type Lab } from "../support/lab.ts";
import { choose, field, field as fieldOf } from "../support/select.ts";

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
const switchRunner = "ControlOrMeta+Shift+E";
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

/** A runner with signed-in agents, in Settings. Each check finds the next of `builds`, and the last one stays. */
async function openRunnerSetup(lab: Lab, profile: string, builds: NonNullable<SetupScript["builds"]>, system: SetupScript["steps"]["system"] = []) {
  const instance = await lab.open(profile);
  const { page } = instance;
  const id = await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("Linux VPS", "linux-dev");
    return (await bridge.getWorkspace()).runners![0]!.id;
  });
  const verified = { action: "check", result: { state: "verified" }, ms: 0 } as const;
  await instance.controlAgent({ type: "runner-script", id, builds, steps: { codex: [verified, verified], claude: [verified, verified], system } });
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Runners" }).click();
  await dialog.getByRole("button", { name: /Linux VPS/ }).click();
  const optional = dialog.getByRole("region", { name: "Optional packages" });
  await expect(optional).toBeVisible();
  await expect(dialog.getByText("Signed in · Subscription verified")).toHaveCount(2);
  return { page, dialog, optional, shot: async (name: string) => {
    await optional.evaluate(element => element.scrollIntoView({ block: "end" }));
    await shoot(dialog, `optional-packages-${name}`);
  } };
}
/** Only Settings offers them. A project that needs them reports its checks as blocked. */
const expectNoOffer = (page: Page) => expect(page.getByText(/optional packages|xvfb|libgtk|make g\+\+|Headless Electron/i)).toHaveCount(0);
const debian = { installer: "apt", system: "Debian GNU/Linux 12 (bookworm)" } as const;
const native: RunnerPackage[] = [...buildPackages.native];
const electron: RunnerPackage[] = [...buildPackages.electron];

test("optional packages are chosen, reviewed and installed each for itself, and a cancelled installation goes on with what is left", async ({ lab }) => {
  const { page, dialog, optional, shot } = await openRunnerSetup(lab, "optional-packages", [
    { ...debian, missing: { native, electron } },
    { ...debian, missing: { native: [], electron } },
    // Nobody can reach it right after the cancellation.
    null,
    { ...debian, missing: { native: [], electron: ["libnss3", "libgbm1"] } },
    { ...debian, missing: { native: [], electron: [] } },
  ], [
    { action: "install", result: { state: "terminal" }, ms: 0 },
    { action: "read", result: { state: "terminal", output: "Setting up make…\r\n" }, ms: 0 },
    { action: "read", result: { state: "closed" }, ms: 1500 },
    { action: "install", result: { state: "terminal" }, ms: 0 },
    { action: "read", result: { state: "terminal", output: "Unpacking xvfb…\r\n" }, ms: 0 },
    { action: "read", result: { state: "terminal" }, ms: 60_000 },
    { action: "install", result: { state: "closed" }, ms: 0 },
  ]);
  const review = optional.getByRole("button", { name: "Review packages" });
  const packages = optional.getByLabel("Packages");
  const box = (name: string) => optional.getByRole("checkbox", { name });
  const checkAgain = dialog.getByRole("button", { name: "Check again" }).first();
  await expect(review).toBeDisabled();
  await expect(dialog.getByText("Debian GNU/Linux 12 (bookworm)")).toBeVisible();
  await box("Native builds").check();
  await shot("choice");

  // The keyboard goes through the review as well, and never past it.
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(optional.getByText("Install on Linux VPS?")).toBeVisible();
  await expect(packages).toHaveText("make g++");
  await shot("review");
  await optional.getByRole("button", { name: "Cancel" }).click();
  await expect(box("Native builds")).toBeChecked();
  await review.click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(optional.locator(".xterm-rows")).toContainText("Setting up make");
  await expect(checkAgain).toBeDisabled();
  await shot("installing");
  await expect(optional.getByText("Installed", { exact: true })).toHaveCount(1);
  await expect(box("Native builds")).toHaveCount(0);
  await expect(optional.getByRole("alert")).toHaveCount(0);
  await shot("partial");

  await box("Headless Electron").check();
  await review.click();
  await expect(packages).toHaveText("xvfb xauth libgtk-3-0 libnss3 libgbm1 libasound2");
  await optional.getByRole("button", { name: "Install packages" }).click();
  await expect(optional.locator(".xterm-rows")).toContainText("Unpacking xvfb");
  await optional.getByRole("button", { name: "Cancel" }).click();
  await expect(optional.getByRole("status")).toHaveText("Checking installed packages…");
  await expect(dialog.getByRole("button", { name: /Linux VPS/ })).toContainText("Reconnecting");
  await expect(optional.getByRole("alert")).toContainText("Still missing: libnss3 and libgbm1.", { timeout: 15_000 });
  await expect(box("Headless Electron")).toBeChecked();
  await shot("retry");

  // The agents were not checked again meanwhile.
  await expect(dialog.getByText("Signed in · Subscription verified")).toHaveCount(2);
  await review.click();
  await expect(packages).toHaveText("libnss3 libgbm1");
  await optional.getByRole("button", { name: "Install packages" }).click();
  await expect(optional.getByText("Ready", { exact: true })).toBeVisible();
  await expect(optional.getByRole("alert")).toHaveCount(0);
  await expect(optional.getByRole("checkbox")).toHaveCount(0);
  await shot("installed");
});

test("without sudo or apt the setup says what is missing and who can install it", async ({ lab }) => {
  const { dialog, optional, shot } = await openRunnerSetup(lab, "optional-packages-closed", [
    { installer: "no-sudo", system: debian.system, missing: { native, electron: [] } },
    { installer: "manual", system: "Alpine Linux v3.22", missing: { native, electron } },
  ]);
  await expect(optional).toContainText("This account needs sudo to install packages.");
  await expect(optional.getByRole("button")).toHaveCount(0);
  await expect(optional.getByRole("checkbox")).toBeDisabled();
  await shot("no-sudo");
  await dialog.getByRole("button", { name: "Check again" }).first().click();
  await expect(optional).toContainText("Automatic installation requires apt.");
  await expect(dialog.getByText("Alpine Linux v3.22")).toBeVisible();
  await shot("unsupported");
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
    await expect(guide).toBeInViewport({ ratio: .99 });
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
  await shot("low");

  const change = storage.getByRole("button", { name: "Change" });
  const use = storage.getByRole("button", { name: "Use this folder" });
  await change.click();
  await expect(warning).toHaveCount(0);
  const row = (name: RegExp) => storage.getByRole("radio", { name });
  await expect(storage.getByRole("radio")).toHaveCount(3);
  await expect(row(/^\/data/)).toBeChecked();
  await expect(storage.locator(".disk").nth(1)).toContainText(/System disk~\/\.octave-runner1[.,]2 GB free/);
  const effect = storage.locator(".storage-effect");
  await expect(effect.locator("dd").first()).toContainText("New sessions, and Node, Claude Code and Codex as Octave installs them");
  await expect(effect.locator("dd").last()).toHaveText("Existing sessions with their files, sign-ins, and programs you installed yourself.");
  await shot("disks");
  await row(/Other folder/).check();
  const path = storage.getByRole("textbox", { name: "Folder on Staging" });
  await expect(path).toBeFocused();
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
  await expect(storage.getByRole("status")).toHaveText("New sessions and agent programs on Staging use /data/octave.");
  await expect(storage).toContainText("/data/octave · 20 GB free");
  await expect(warning).toHaveCount(0);
  expect(await saved()).toBe("/data/octave");
  await shot("saved");
  await change.click();
  await expect(row(/^\/data/)).toBeChecked();
  await row(/Other folder/).check();
  await path.fill("/home/sample/work");
  await use.click();
  await expect(storage.getByRole("status")).toHaveText("New sessions and agent programs on Staging use /home/sample/work, on the system disk.");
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
  await expect(warning).toContainText("/data/octave is not available. Check that its disk is mounted. Agents cannot start until then.");
  await shot("missing");

  // What stays is named, with its size and the reason.
  const MB = 1024 ** 2;
  const old = { folder: "/home/sample/.octave-runner" };
  await again({ ...on("/data/octave", "/data", data.free), oldPrograms: [
    { ...old, name: "node-24.24.0", size: 121 * MB, reason: "agent" },
    { ...old, name: "cli-claude", size: 240 * MB, reason: "process", detail: "claude (4242)" },
    { ...old, name: "cli-codex", size: 180 * MB, reason: "hidden", detail: "ssh-agent (812)" },
    { ...old, name: "adapters-5631d5", size: 800 * MB, reason: "delete", detail: "Permission denied" },
    { ...old, name: "runner-fd24b5.mjs", size: 3 * MB, reason: "next-start" },
  ] });
  const left = storage.getByRole("region", { name: "Old programs" });
  await expect(left.getByRole("listitem")).toHaveText([
    /^Node 24\.24\.0121 MBAn agent still works with it\./,
    /^Claude Code240 MBclaude \(4242\) still uses it\./,
    /^Codex180 MBOctave may not see which programs ssh-agent \(812\) uses\. It has to end first\./,
    /^Agent adapters800 MBCould not be deleted: Permission denied/,
    /^Agent runner3 MBReplaced when the next agent starts\./,
  ]);
  await expect(left).toContainText(/Old programs1[.,]3 GB/);
  await expect(left.getByRole("listitem").first()).toContainText("/home/sample/.octave-runner");
  await shot("old-programs");
  await again({ ...on("/data/octave", "/data", data.free), oldPrograms: [] });
  await expect(left).toHaveCount(0);
});

/** Holds each check of a machine until the test answers it. */
async function holdChecks(instance: Instance) {
  await instance.app.evaluate(({ ipcMain }) => {
    const original = (ipcMain as any)._invokeHandlers.get("octave:command");
    const shared = globalThis as unknown as { checks: ((answer: unknown) => void)[] };
    shared.checks = [];
    ipcMain.removeHandler("octave:command");
    ipcMain.handle("octave:command", (event, input) => input.type === "runner.check" ? new Promise(resolve => { shared.checks.push(resolve); }) : original(event, input));
  });
  return {
    count: () => instance.app.evaluate(() => (globalThis as unknown as { checks: unknown[] }).checks.length),
    answer: (index: number, answer: object | null) => instance.app.evaluate((_, [index, answer]) => (globalThis as unknown as { checks: ((answer: unknown) => void)[] }).checks[index]!(answer), [index, answer] as const),
  };
}

test("machine details fold with one motion, turn around where they are and follow late checks", async ({ lab }) => {
  const instance = await lab.open("runner-fold");
  const { page } = instance;
  const id = await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("nuc-worker", "octave-worker");
    return (await bridge.getWorkspace()).runners![0]!.id;
  });
  const verified = { action: "check", result: { state: "verified" }, ms: 0 } as const;
  await instance.controlAgent({ type: "runner-script", id, steps: { codex: [verified], claude: [verified] },
    storage: { now: { folder: "/data/octave", mount: "/data", free: 20 * 1024 ** 3, disks: [] }, answers: {} } });
  const checks = await holdChecks(instance);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Runners" }).click();
  const mac = dialog.getByRole("button", { name: /^This Mac/ });
  const worker = dialog.getByRole("button", { name: /nuc-worker/ });
  const fold = (row: Locator) => row.locator("xpath=following-sibling::*[1]");
  const list = dialog.locator(".machines");
  const settled = () => expect.poll(() => list.evaluate((element: any) => element.getAnimations({ subtree: true }).filter((one: any) => one.transitionProperty).length)).toBe(0);
  const state = (row: Locator) => row.evaluate((row: any) => {
    const { getComputedStyle, DOMMatrix } = globalThis as any;
    const fold = row.nextElementSibling;
    const { a, b } = new DOMMatrix(getComputedStyle(row.querySelector('[data-icon="disclosure"]')).transform);
    const box = fold.getBoundingClientRect();
    return { height: box.height, opacity: Number(getComputedStyle(fold).opacity), angle: Math.round(Math.atan2(b, a) * 180 / Math.PI),
      gap: (fold.nextElementSibling ?? row).getBoundingClientRect().top - (fold.nextElementSibling ? box.bottom : row.getBoundingClientRect().top) };
  });
  /** Clicks and holds the transitions that it starts, so that a slow machine changes nothing. */
  const clickAndHold = (row: Locator) => row.evaluate(async (row: any) => {
    const frame = () => new Promise((resolve) => (globalThis as any).requestAnimationFrame(resolve));
    row.click();
    // Until then the transitions of the click before are still there.
    await frame();
    for (let each = 0; each < 10; each++) {
      const running = row.parentElement.getAnimations({ subtree: true }).filter((one: any) => ["height", "opacity", "transform"].includes(one.transitionProperty) && !one.effect.target.closest(".opal"));
      for (const one of running) one.pause();
      if (running.some((one: any) => one.transitionProperty === "height")) {
        for (const one of running) one.currentTime = 0;
        return running.map((one: any) => `${one.transitionProperty} ${one.effect.getTiming().duration} ${one.effect.getTiming().easing}`).sort();
      }
      await frame();
    }
    throw new Error("Nothing moves.");
  });
  const at = (time: number) => list.evaluate((element: any, time) => {
    for (const one of element.getAnimations({ subtree: true })) if (one.transitionProperty && one.playState === "paused") one.currentTime = time;
  }, time);
  const play = () => list.evaluate((element: any) => { for (const one of element.getAnimations({ subtree: true })) if (one.playState === "paused") one.play(); });

  await settled();
  await shoot(dialog, "runner-fold-collapsed");
  const closed = { height: 0, opacity: 0, angle: 0, gap: 0 };
  expect(await state(mac)).toEqual(closed);
  const motion = ["height 190 cubic-bezier(0.23, 1, 0.32, 1)", "opacity 130 ease", "transform 190 cubic-bezier(0.23, 1, 0.32, 1)"];

  await test.step("opens and closes without a jump at either end", async () => {
    expect(await clickAndHold(mac)).toEqual(motion);
    expect(await state(mac)).toEqual(closed);
    await at(40);
    const early = await state(mac);
    await at(189.9);
    const end = await state(mac);
    await play();
    await settled();
    const open = await state(mac);
    expect(open).toMatchObject({ opacity: 1, angle: 90, gap: 0 });
    expect(early.height).toBeGreaterThan(0);
    expect(early.height).toBeLessThan(open.height);
    expect(early.opacity).toBeLessThan(1);
    expect(early.gap).toBeCloseTo(0, 1);
    expect(end.height).toBeCloseTo(open.height, 0);
    await shoot(dialog, "runner-fold-mac");

    expect(await clickAndHold(mac)).toEqual(motion);
    expect((await state(mac)).height).toBeCloseTo(open.height, 1);
    await expect(mac).toHaveAttribute("aria-expanded", "false");
    await at(40);
    const before = await state(mac);
    await page.screenshot({ path: "test-reports/screenshots/runner-fold-moving.png", scale: "css" });
    await clickAndHold(mac);
    const after = await state(mac);
    expect(after.height).toBeCloseTo(before.height, 0);
    expect(after.opacity).toBeCloseTo(before.opacity, 1);
    expect(after.angle).toBe(before.angle);
    await play();
    await settled();
    expect(await state(mac)).toEqual(open);
  });

  await test.step("only the last of several quick choices stays open", async () => {
    await list.evaluate(async (element: any) => {
      for (const index of [1, 0, 1, 0, 1]) {
        element.querySelectorAll(".machine")[index].click();
        await new Promise((resolve) => (globalThis as any).requestAnimationFrame(resolve));
      }
    });
    await settled();
    await expect(mac).toHaveAttribute("aria-expanded", "false");
    await expect(worker).toHaveAttribute("aria-expanded", "true");
    expect(await state(mac)).toEqual(closed);
    await expect(fold(mac).locator(".machine-detail")).toHaveCount(0);
  });

  await test.step("a late answer opens nothing and starts nothing", async () => {
    const last = await checks.count() - 1;
    await clickAndHold(worker);
    await checks.answer(last, { codex: true, claude: true });
    await expect(worker).toContainText("Connected");
    await expect(fold(worker).getByText("Codex", { exact: true })).toHaveCount(0);
    await play();
    await settled();
    await expect(worker).toHaveAttribute("aria-expanded", "false");
    expect(await state(worker)).toEqual(closed);
    await expect(fold(worker).locator(".machine-detail")).toHaveCount(0);
  });

  await test.step("failure, retry and success move the height", async () => {
    await worker.focus();
    await page.keyboard.press("Enter");
    await expect(worker).toHaveAttribute("aria-expanded", "true");
    await expect(worker).toBeFocused();
    await settled();
    const heights = () => fold(worker).evaluate((fold: any) => {
      const shared = globalThis as any;
      shared.heights = [];
      const sample = () => { shared.heights.push(fold.getBoundingClientRect().height); shared.sampling = shared.requestAnimationFrame(sample); };
      sample();
    });
    /** All heights between the two ends, which a jump would not have. */
    const moved = async (grows: boolean) => {
      await settled();
      const all: number[] = await page.evaluate(() => { const shared = globalThis as any; shared.cancelAnimationFrame(shared.sampling); return shared.heights; });
      const [from, to] = [all[0]!, all.at(-1)!];
      expect(grows ? to - from : from - to).toBeGreaterThan(5);
      expect(all.filter((height) => height > Math.min(from, to) + .5 && height < Math.max(from, to) - .5).length).toBeGreaterThan(0);
      const { content, shown } = await fold(worker).evaluate((fold: any) => ({ content: fold.firstElementChild.getBoundingClientRect().height, shown: fold.getBoundingClientRect().height }));
      expect(shown).toBeCloseTo(content, 1);
    };
    await heights();
    await checks.answer(await checks.count() - 1, null);
    await expect(fold(worker).getByText("Check the SSH host and connection.")).toBeVisible();
    await moved(true);
    await shoot(dialog, "runner-fold-offline");
    await heights();
    await fold(worker).getByRole("button", { name: "Check again" }).click();
    await expect(fold(worker).getByText("Check the SSH host and connection.")).toHaveCount(0);
    await moved(false);
    await heights();
    await checks.answer(await checks.count() - 1, { codex: true, claude: true });
    await expect(fold(worker).getByText("/data/octave · 20 GB free")).toBeVisible();
    await expect(fold(worker).getByText("Signed in · Subscription verified")).toHaveCount(2);
    await moved(true);
    await shoot(dialog, "runner-fold-connected");
  });

  await test.step("closed details take no focus, and reduced motion moves nothing", async () => {
    await clickAndHold(worker);
    await worker.focus();
    await page.keyboard.press("Tab");
    await expect(fold(worker).locator(":focus")).toHaveCount(0);
    await play();
    await settled();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mac.focus();
    await page.keyboard.press("Space");
    expect(await list.evaluate((element: any) => element.getAnimations({ subtree: true }).filter((one: any) => ["height", "transform"].includes(one.transitionProperty)).length)).toBe(0);
    expect(await state(mac)).toMatchObject({ opacity: 1, angle: 90 });
    await expect.poll(async () => (await state(mac)).height).toBeGreaterThan(50);
    await page.keyboard.press("Space");
    await expect(fold(mac).locator(".machine-detail")).toHaveCount(0);
  });

  await test.step("the form folds the same way, and sends nothing while it closes", async () => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await dialog.getByRole("button", { name: "Add runner" }).click();
    await dialog.getByLabel("Display name").fill("Build VPS");
    await dialog.getByLabel("SSH host").fill("build-box");
    await shoot(dialog, "runner-fold-form");
    await settled();
    await dialog.evaluate(async (element: any) => {
      const { KeyboardEvent, navigator, requestAnimationFrame } = globalThis as any;
      const isMac = navigator.platform.startsWith("Mac");
      const form = element.querySelector("form");
      form.querySelector("button[type=button]").click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const closing = form.closest(".fold").getAnimations();
      for (const one of closing) one.pause();
      if (!closing.length || !form.isConnected) throw new Error("The form does not fold.");
      form.querySelector("input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true }));
      for (const one of closing) one.play();
    });
    await expect(dialog.getByLabel("SSH host")).toHaveCount(0);
    expect(await page.evaluate(async () => (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).runners!.map(({ name }) => name))).toEqual(["nuc-worker"]);
  });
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
  const field = (name: string) => fieldOf(page, name);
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
  await field("Runner").click();
  await page.screenshot({ path: "test-reports/screenshots/runners-picker.png", scale: "css", animations: "disabled" });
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
  await field("Runner").click();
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
  await button("Review handoff").click();
  const launch = page.locator(".handoff-modal");
  const picker = launch.getByRole("combobox", { name: "Runner" });
  await expect(picker).toContainText("Paris VPS");
  await expect(field(launch, "Start from")).toHaveText("main");
  await expect(launch.getByRole("button", { name: /Setup command/ })).toBeVisible();
  await expect(launch.getByRole("button", { name: "Approve & start" })).toBeEnabled();
  await launch.screenshot({ path: "test-reports/screenshots/runners-handoff.png", scale: "css", animations: "disabled" });
  await picker.click();
  await expect(machines(page)).toHaveText(["This Mac", "Paris VPS Default"]);
  await shoot(page, "runners-handoff-list");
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

test("a runner that cannot be set up for agents says why, and a message that stayed here names its file", async ({ lab }) => {
  const options = { scenario: "busy-workspace" } as const;
  let octave = await lab.open("runner-setup", options);
  await octave.page.evaluate(async (projectId) => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    const { catalog } = await bridge.getWorkspace();
    const backend = catalog.backends.find(({ availability }) => availability.status === "available")!;
    const created = await bridge.createDiscussion("setup", projectId, "Seat map");
    if (created.status !== "accepted") throw new Error("Not created");
    const sent = await bridge.submitMessage("setup", "setup-message", "Plan the seat map", { backendId: backend.id, modelId: null, thinkingId: null });
    if (sent.status !== "accepted") throw new Error(JSON.stringify(sent));
  }, fixtureIds.octave);
  const change = async (sql: string, ...values: string[]) => {
    await octave.quit();
    const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"));
    database.prepare(sql).run(...values);
    database.close();
    octave = await lab.open("runner-setup", options);
    await octave.openRow("Octave", "Seat map");
  };
  for (const [issue, words] of [
    [{ problem: "no-download", detail: "nodejs.org: timed out" }, "The runner could not download what its agents need, so nothing was sent. Check its internet connection and send again. (nodejs.org: timed out)"],
    [{ problem: "unsupported", detail: "Needs glibc 2.28 or later" }, "Agents cannot run on the system of this runner, so nothing was sent. (Needs glibc 2.28 or later)"],
    [{ problem: "full" }, "The runner has no room for what its agents need, so nothing was sent. Free up space there and send again."],
    [{ problem: "not-writable" }, "Octave cannot write to its folder on the runner, so nothing was sent. Check its permissions and send again."],
    [{ problem: "not-mounted", detail: "/data/octave" }, "The storage folder of this runner is not available, so nothing was sent. Check that its disk is mounted and send again. (/data/octave)"],
    [{ problem: "incomplete", detail: "Claude Code for linux-x64 is missing" }, "Octave could not install the agents completely on the runner, so nothing was sent. Send again to install them once more. (Claude Code for linux-x64 is missing)"],
  ] as const) {
    await change("UPDATE runs SET status = 'failed', failure = 'runner-setup', runner_setup = ? WHERE discussion_id = 'setup'", JSON.stringify(issue));
    await expect(octave.page.getByText(words)).toBeVisible();
    await expect(octave.page.getByRole("button", { name: "Send again" })).toBeVisible();
    await shoot(octave.page, `runner-setup-${issue.problem}`);
  }
  // The agent was there and refused. What it said is saved with the run.
  for (const [name, startError, words] of [
    ["reason", { reason: "Sandbox required but unavailable: bubblewrap (bwrap) not installed, socat not installed" }, "Sandbox required but unavailable: bubblewrap (bwrap) not installed, socat not installed"],
    ["output", { reason: "Error: Cannot find module './cli.js'\nNode.js v24.15.0", isOutput: true }, "The agent gave no reason. The last lines of its error output:"],
    ["none", { reason: null }, "The agent gave no reason."],
  ] as const) {
    await change("UPDATE runs SET failure = 'start-failed', runner_setup = NULL, start_error = ? WHERE discussion_id = 'setup'", JSON.stringify(startError));
    await expect(octave.page.getByText(/did not start/)).toBeVisible();
    await expect(octave.page.locator(".start-error")).toContainText(words);
    if (startError.reason !== null) await expect(octave.page.locator(".start-error samp")).toHaveText(startError.reason);
    await expect(octave.page.getByText("Plan the seat map").first()).toBeVisible();
    await expect(octave.page.getByRole("button", { name: "Send again" })).toBeVisible();
    await shoot(octave.page, `start-error-${name}`);
  }
  await change("INSERT INTO steers (id, discussion_id, run_id, text, draft, status, undelivered) SELECT 'returned', discussion_id, id, 'Use this layout', 'Use this layout', 'returned', ? FROM runs WHERE discussion_id = 'setup'", JSON.stringify({ name: "seat-map.png", reason: "missing" }));
  const card = octave.page.getByRole("region", { name: "Message not delivered" });
  await expect(card).toContainText("“seat-map.png” is no longer on this Mac, so this message was not delivered. Attach it again.");
  await expect(card.getByRole("button", { name: "Edit" })).toBeEnabled();
  await shoot(octave.page, "steer-attachment-returned");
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
  await expect(start.locator(".button-label > span")).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(start.locator("kbd")).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(picker.locator("span")).toHaveText("This Mac");
  await expect(picker).toHaveAttribute("title", /^Runner: This Mac \(/);
  await expect(note).toHaveCount(0);
  await shoot(handoff, "handoff-runner-local");

  await picker.click();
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
  await page.keyboard.press(switchRunner);
  await expect(picker).toHaveAttribute("aria-expanded", "false");
  await expect(picker.locator("span")).toHaveText("data-box");
  await shoot(handoff, "handoff-runner-starting");
  await expect(handoff.getByRole("button", { name: "Starting" })).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Enter");
  expect(await launches.sent()).toEqual([dataBox]);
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

test("the runner chosen in Handoff stays when a repository is chosen after it", async ({ lab }) => {
  const instance = await lab.open("handoff-missing");
  const { page } = instance;
  await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.addRunner("data-box", "sample-0");
  });
  const handoff = await openReadyHandoff(instance);
  await choose(page, "Runner", "data-box");
  await instance.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, createRepository(join(lab.root, "sample"), { "README.md": "# Sample\n" }));
  await handoff.getByRole("button", { name: "Choose repository…" }).click();
  await expect(handoff.getByRole("button", { name: "Approve & start" })).toBeEnabled();
  await expect(field(handoff, "Runner").locator("span")).toHaveText("data-box");
  await field(handoff, "Runner").click();
  await expect(machines(page)).toHaveText(["This Mac Default", "data-box"]);
  await page.getByRole("option", { name: "This Mac" }).click();
  await expect(field(handoff, "Runner").locator("span")).toHaveText("This Mac");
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
    await resize(instance, 380, 700);
    await expect(name).toBeHidden();
    await expect(picker).toHaveAttribute("title", /^Runner: This Mac \(/);
    await shoot(page, `new-${mode.toLowerCase()}-narrow`);
  }
  // The modes share one height.
  expect(heights.size).toBe(1);
});

test("the shortcut switches between two machines without the list, in New Discussion and in Handoff", async ({ lab }) => {
  const { instance, page } = await openProject(lab, "switch-runner", ["nuc-worker"]);
  const before = await preferences(page);
  await page.locator(".new-discussion").click();
  const dialog = page.locator(".discussion-start");
  await dialog.getByRole("button", { name: /^O?\s*Octave/ }).click();
  const picker = field(dialog, "Runner");
  const announced = dialog.getByRole("status").filter({ hasText: "Runner: " });
  const note = dialog.getByText(/Brief and Studio edits sync/);
  const prompt = dialog.getByLabel("First message");
  await prompt.fill("Keep words");
  await prompt.evaluate((element: any) => element.setSelectionRange(5, 5));
  const heights = new Set([(await dialog.boundingBox())!.height]);

  await page.keyboard.press(switchRunner);
  await expect(picker.locator("span")).toHaveText("nuc-worker");
  await expect(picker).toHaveAccessibleName("Runner: nuc-worker");
  await expect(picker).toHaveAttribute("title", /^Runner: nuc-worker \(.+ switches\)$/);
  await expect(announced).toHaveText("Runner: nuc-worker");
  await expect(picker).toHaveAttribute("aria-expanded", "false");
  await expect(note).toBeVisible();
  await expect(prompt).toBeFocused();
  // Typing goes on at the cursor.
  await page.keyboard.type("these ");
  await expect(prompt).toHaveValue("Keep these words");
  heights.add((await dialog.boundingBox())!.height);
  await shoot(page, "switch-new-discussion");
  await page.keyboard.press(switchRunner);
  await expect(picker.locator("span")).toHaveText("This Mac");
  await expect(announced).toHaveText("Runner: This Mac");
  await expect(note).toHaveCount(0);
  // The note has its place from the start, so nothing jumps.
  expect(heights.size).toBe(1);

  await test.step("held down, the keys switch once", async () => {
    await page.keyboard.down("ControlOrMeta");
    await page.keyboard.down("Shift");
    for (let press = 0; press < 4; press++) await page.keyboard.down("E");
    await page.keyboard.up("E");
    await page.keyboard.up("Shift");
    await page.keyboard.up("ControlOrMeta");
    await expect(picker.locator("span")).toHaveText("nuc-worker");
  });

  await test.step("an open list stays open and shows the new choice", async () => {
    await picker.click();
    await page.keyboard.press(switchRunner);
    await expect(picker).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("option", { name: "This Mac" })).toHaveAttribute("aria-selected", "true");
    await shoot(page, "switch-open-list");
    // The keys go on from there.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(picker.locator("span")).toHaveText("nuc-worker");
    await picker.click();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    await expect(dialog).toBeVisible();
  });
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await expect(field(dialog, "Thinking level")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+Shift+M");
  await expect(field(dialog, "Model")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const handoff = await openReadyHandoff(instance);
  const runner = field(handoff, "Runner");
  const focused = handoff.getByRole("button", { name: "Edit brief" });
  await focused.focus();
  for (const name of ["nuc-worker", "This Mac"]) {
    await page.keyboard.press(switchRunner);
    await expect(runner.locator("span")).toHaveText(name);
    await expect(runner).toHaveAttribute("aria-expanded", "false");
    await expect(focused).toBeFocused();
    await expect(handoff.getByText(/Setup, edits and tests run there/)).toHaveCount(name === "This Mac" ? 0 : 1);
    await shoot(handoff, `switch-handoff-${name === "This Mac" ? "local" : "remote"}`);
  }
  expect(await preferences(page)).toEqual(before);
});

test("the shortcut goes through all enabled machines, and opens the list when there is no other", async ({ lab }) => {
  const { page, ids } = await openProject(lab, "switch-many", ["data-box", "build-vps", "nuc-worker"]);
  const enable = (id: string, enabled: boolean) => page.evaluate(([id, enabled]) => (globalThis as unknown as { octave: OctaveBridge }).octave.enableRunner(id, enabled), [id, enabled] as const);
  const open = async () => {
    // A window does not hear of changes that go past it.
    await page.reload();
    await page.locator(".new-discussion").click();
  };
  const picker = field(page.locator(".discussion-start"), "Runner");
  const expectNext = async (...names: string[]) => {
    for (const name of names) {
      await page.keyboard.press(switchRunner);
      await expect(picker.locator("span")).toHaveText(name);
      await expect(picker).toHaveAttribute("aria-expanded", "false");
    }
  };
  await open();
  await expectNext("data-box", "build-vps", "nuc-worker", "This Mac", "data-box");

  await enable(ids[1]!, false);
  await open();
  await expectNext("data-box", "nuc-worker", "This Mac");

  // From a default that is disabled itself, to the next one after it.
  await page.evaluate(async ([runner]) => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    await bridge.enableRunner(runner!, true);
    await bridge.preferRunner({ mode: "discussion", runner: runner!, projectId: null });
    await bridge.enableRunner(runner!, false);
  }, [ids[1]!]);
  await open();
  await expect(picker.locator("span")).toHaveText("build-vps");
  await expectNext("nuc-worker", "This Mac");

  await page.evaluate(() => (globalThis as unknown as { octave: OctaveBridge }).octave.preferRunner({ mode: "discussion", runner: "local", projectId: null }));
  for (const id of ids) await enable(id, false);
  await open();
  await expect(picker).not.toHaveAttribute("title", /switches/);
  await page.keyboard.press(switchRunner);
  await expect(picker).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press(switchRunner);
  await expect(picker).toHaveAttribute("aria-expanded", "false");
  await expect(picker.locator("span")).toHaveText("This Mac");
});

/** How the dialog stands in its window. Everything is measured at once, between two frames. */
const layoutOf = (dialog: Locator) => dialog.evaluate((element: any) => {
  const { innerWidth, innerHeight } = globalThis as any;
  const box = (part: any) => part.getBoundingClientRect();
  const all: any[] = [...element.querySelectorAll("button, textarea")].filter(part => !part.closest("[popover]") && part.checkVisibility());
  const footer = element.querySelector("footer")!;
  const inFooter = all.filter(part => footer.contains(part));
  const { left, top, right, bottom } = box(element);
  const above = element.querySelector(".above-footer")!;
  const visible = (part: any) => part !== null && part.checkVisibility();
  const isInside = (part: any) => box(part).left >= left && box(part).right <= right + 0.5 && box(part).bottom <= bottom + 0.5;
  const overlaps = (a: any, b: any) => box(a).left < box(b).right - 0.5 && box(b).left < box(a).right - 0.5 && box(a).top < box(b).bottom - 0.5 && box(b).top < box(a).bottom - 0.5;
  return {
    margin: Math.min(left, top, innerWidth - right, innerHeight - bottom),
    width: right - left,
    writing: element.querySelector(".writing")!.clientWidth,
    text: box(element.querySelector("textarea")!).height,
    // Controls of one line share their middle, whatever their height.
    lines: inFooter.map(part => (box(part).top + box(part).bottom) / 2).sort((a, b) => a - b).filter((middle, index, all) => index === 0 || middle - all[index - 1]! > 4).length,
    sideways: [element, footer, above].some(part => part.scrollWidth > part.clientWidth),
    scrolls: above.scrollHeight > above.clientHeight || element.scrollHeight > element.clientHeight,
    // The row of projects may scroll, so only its own frame counts.
    outside: all.filter(part => !part.closest("nav") && !isInside(part)).map(part => part.textContent || part.ariaLabel),
    overlapping: all.flatMap((part, index) => all.slice(index + 1).filter(other => overlaps(part, other)).map(other => `${part.textContent} / ${other.textContent}`)),
    runnerName: visible(footer.querySelector('[data-shortcut="E"] span')),
    badge: visible(footer.querySelector(".select .default-badge")),
    hint: visible(footer.querySelector(".primary kbd")),
  };
});

/** A window with the dialog open, and a model whose name carries the "Default" badge. */
async function openRoomy(lab: Lab, profile: string, runner: string) {
  const opened = await openProject(lab, profile, [runner]);
  const { page, instance } = opened;
  await page.locator(".new-discussion").click();
  const dialog = page.locator(".discussion-start");
  await dialog.getByRole("button", { name: /^O?\s*Octave/ }).click();
  const model = field(dialog, "Model").locator("span").first();
  /** Stands in for the model of an agent. The samples have only short names without a badge. */
  const rename = (name: string, badge = false) => model.evaluate((element, [name, badge]) => {
    const { document } = globalThis as any;
    element.textContent = name;
    if (badge) element.append(Object.assign(document.createElement("em"), { className: "default-badge", textContent: "Default" }));
  }, [name, badge] as const);
  const mode = async (name: "Discussion" | "Implementation") => {
    await dialog.getByRole("button", { name, exact: true }).click();
    if (name === "Implementation") await expect(field(dialog, "Starting branch")).toBeEnabled();
  };
  const size = async (width: number, height: number) => {
    await resize(instance, width, height);
    await expect.poll(() => page.evaluate(() => { const { outerWidth, outerHeight } = globalThis as any; return outerWidth + "x" + outerHeight; })).toBe(`${width}x${height}`);
    // Container queries follow with the next frame.
    await page.evaluate(() => new Promise(done => { const { requestAnimationFrame } = globalThis as any; requestAnimationFrame(() => requestAnimationFrame(done)); }));
  };
  return { ...opened, dialog, model, rename, mode, size };
}

test("New Discussion has room, and its footer gives way in order as the window narrows", async ({ lab }) => {
  const { page, dialog, model, rename, mode, size } = await openRoomy(lab, "roomy", "nuc-worker");
  const picker = field(dialog, "Runner");
  const name = picker.locator("span");
  await size(1340, 840);
  for (const each of ["Discussion", "Implementation"] as const) {
    await mode(each);
    await rename("Claude", true);
    expect(await layoutOf(dialog)).toMatchObject({ width: 920, text: 240, lines: 1, sideways: false, scrolls: false, badge: true, hint: true, runnerName: true, outside: [], overlapping: [] });
    await shoot(page, `roomy-${each.toLowerCase()}`);
  }
  for (const machine of ["nuc-worker", "This Mac"]) {
    await page.keyboard.press(switchRunner);
    await expect(name).toHaveText(machine);
    for (const text of [name, model, field(dialog, "Starting branch").locator("span")]) expect(await isCutOff(text)).toBe(false);
  }

  await dialog.locator("textarea").fill("Keep these words");
  await page.keyboard.press(switchRunner);
  for (const each of ["Implementation", "Discussion"] as const) {
    await mode(each);
    await dialog.locator("textarea").fill("Keep these words");
    if (each === "Discussion") await page.keyboard.press(switchRunner);
    await expect(name).toHaveText("nuc-worker");
    await rename("Claude", true);
    /** The steps that were seen on the way, from the widest window to the narrowest. */
    const steps: string[] = [];
    for (let width = 1340; width >= 340; width -= width > 960 ? 95 : 20) {
      // Below its smallest size, the window stands in for one that is zoomed in.
      await size(width, width < 760 ? 640 : Math.round(480 + (width - 760) * 0.62));
      const layout = await layoutOf(dialog);
      expect(layout, `${each} at ${width}`).toMatchObject({ sideways: false, outside: [], overlapping: [] });
      expect(layout.margin, `${each} at ${width}`).toBeGreaterThanOrEqual(13.5);
      expect(layout.lines, `${each} at ${width}`).toBeLessThanOrEqual(width >= 760 ? 1 : 2);
      const step = [layout.badge && layout.hint ? "all" : "no extras", layout.runnerName ? "name" : "icon", layout.lines].join(" ");
      if (step !== steps.at(-1)) steps.push(step);
    }
    // At 710 px, the projects move above the message, and their width goes to the footer. The steps then come once more.
    const narrowing = each === "Discussion" ? ["no extras name 1", "no extras name 2"] : ["no extras name 1", "no extras icon 1", "no extras name 2"];
    expect(steps).toEqual(["all name 1", ...narrowing, ...narrowing, "no extras icon 2"]);
    await expect(picker).toHaveAccessibleName("Runner: nuc-worker");
    await expect(dialog.locator("textarea")).toHaveValue("Keep these words");
    await expect(dialog.locator("textarea")).toBeFocused();
    await size(1340, 840);
  }
});

test("New Discussion stays usable in the smallest window and when zoomed in", async ({ lab }) => {
  const { page, dialog, rename, mode, size } = await openRoomy(lab, "roomy-small", "Machine for long integration runs");
  const lists = async (at: string) => {
    for (const label of ["Runner", "Model", "Thinking level"]) {
      await field(dialog, label).click();
      const list = page.locator(":popover-open");
      await expect(list, `${label} at ${at}`).toBeInViewport({ ratio: 1 });
      if (label === "Runner") await shoot(page, `roomy-list-${at}`);
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
    }
  };
  await size(760, 480);
  for (const each of ["Discussion", "Implementation"] as const) {
    await mode(each);
    await page.keyboard.press(switchRunner);
    await expect(dialog.locator(".runner-note")).toBeVisible();
    await rename("Claude", true);
    expect(await layoutOf(dialog)).toMatchObject({ lines: 1, scrolls: false, sideways: false, outside: [], overlapping: [], runnerName: each === "Discussion" });
    await shoot(page, `roomy-smallest-${each.toLowerCase()}`);
  }

  await test.step("the footer follows the project sidebar", async () => {
    const divider = dialog.getByRole("separator");
    await divider.focus();
    const writing = (await layoutOf(dialog)).writing;
    await page.keyboard.press("End");
    await expect.poll(async () => (await layoutOf(dialog)).writing).toBe(writing - 104);
    expect(await layoutOf(dialog)).toMatchObject({ lines: 2, scrolls: false, sideways: false, outside: [], overlapping: [], runnerName: true });
    await shoot(page, "roomy-wide-sidebar");
    await page.keyboard.press("Enter");
  });
  await lists("smallest");

  await test.step("long names are shortened at every width", async () => {
    await field(dialog, "Starting branch").locator("span").evaluate(element => { element.textContent = "feature/a-very-long-branch-name"; });
    for (const width of [1340, 940, 924, 880, 820, 760, 708, 650, 560, 545, 470, 455, 420, 400, 340]) {
      await size(width, 640);
      await rename("Claude with a very long name of a model", true);
      expect(await layoutOf(dialog), `at ${width}`).toMatchObject({ sideways: false, outside: [], overlapping: [], lines: width > 550 ? 1 : 2 });
      expect((await field(dialog, "Model").boundingBox())!.width, `model at ${width}`).toBeGreaterThan(60);
      if ([1340, 880, 340].includes(width)) await shoot(page, `roomy-long-${width}`);
    }
  });

  await test.step("attachments scroll above the footer", async () => {
    await size(760, 480);
    await dialog.locator("textarea").fill("Line\n".repeat(30));
    await dialog.locator('input[type="file"]').setInputFiles(Array.from({ length: 12 }, (_, index) => ({ name: `notes-${index}.txt`, mimeType: "text/plain", buffer: Buffer.from("notes") })));
    await expect(dialog.getByRole("button", { name: /Remove notes-/ })).toHaveCount(12);
    expect(await layoutOf(dialog)).toMatchObject({ scrolls: true, sideways: false });
    await expect(dialog.locator(".primary")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("button", { name: "Close" })).toBeInViewport({ ratio: 1 });
    await shoot(page, "roomy-attachments");
    await dialog.getByRole("button", { name: "Remove notes-11.txt" }).scrollIntoViewIfNeeded();
    await expect(dialog.getByRole("button", { name: "Remove notes-11.txt" })).toBeInViewport({ ratio: 1 });
    await expect(dialog.locator(".primary")).toBeInViewport({ ratio: 1 });
  });

  await test.step("zoomed in, the projects are above the message", async () => {
    await size(520, 640);
    const projects = (await dialog.getByRole("navigation", { name: "Project" }).boundingBox())!;
    expect(projects.y + projects.height).toBeLessThanOrEqual((await dialog.getByRole("group", { name: "Mode" }).boundingBox())!.y);
    await shoot(page, "roomy-zoomed");
    await lists("zoomed");
    // Twice the size in the smallest window. All of the dialog scrolls there.
    await size(380, 260);
    await lists("double");
    for (const button of [dialog.locator(".primary"), dialog.getByRole("button", { name: "Close" })]) {
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    await shoot(page, "roomy-double");
  });
});

test("an implementation shows the tools of its project, names a missing one, and takes another setup command", async ({ lab }) => {
  let { instance, page, ids: [runner] } = await openProject(lab, "project-tools", ["build-vps"]);
  let octave = instance;
  await page.evaluate(async (projectId) => {
    const bridge = (globalThis as unknown as { octave: OctaveBridge }).octave;
    const { repositories, catalog } = await bridge.getWorkspace();
    const repositoryId = repositories.find((one) => one.projectId === projectId)!.id;
    const look = await bridge.implementations.look(repositoryId);
    if (look.status !== "found") throw new Error(look.reason);
    const { ref, commit } = look.base.branches[0]!;
    const backendId = catalog.backends.find(({ availability }) => availability.status === "available")!.id;
    const result = await bridge.implementations.launch({ launchId: "tools", repositoryId, baseRef: ref, base: commit, selection: { backendId, modelId: null, thinkingId: null }, setupCommand: null, source: { type: "goal", goal: "Sort the search results", discussionId: null } });
    if (result.status !== "accepted") throw new Error(JSON.stringify(result));
  }, fixtureIds.octave);
  await expect.poll(() => page.evaluate(async () => (await (globalThis as unknown as { octave: OctaveBridge }).octave.getWorkspace()).implementations[0]?.status)).toBe("started");
  /** As on a runner, with what it would have said. The machine is not there. */
  const change = async (values: { status: string; tools?: object; issue?: object; setup?: string }) => {
    await octave.quit();
    const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"));
    database.exec("UPDATE runs SET status = 'completed'");
    database.prepare("INSERT OR IGNORE INTO discussion_runners(discussion, runner, session) SELECT discussion_id, ?, 'sample' FROM implementations").run(runner!);
    database.exec("INSERT OR IGNORE INTO remote_setup(discussion, attempt) SELECT discussion_id, 'sample' FROM implementations");
    database.prepare("UPDATE implementations SET branch = 'octave/sort-results', status = ?, tools = ?, issue = ?, setup_command = ?, setup_state = ?")
      .run(values.status, values.tools ? JSON.stringify(values.tools) : null, values.issue ? JSON.stringify(values.issue) : null, values.setup ?? null, values.setup ? "waiting" : "none");
    database.close();
    octave = await lab.open("project-tools");
    page = octave.page;
    await octave.openRow("Octave", "Sort the search results");
  };

  const pnpm = { name: "pnpm", version: "11.25.0", source: "package.json" };
  await change({ status: "blocked", setup: "pnpm install", issue: { code: "tools-missing", message: "Node 22.23.2: it could not be downloaded (error sending request).", tools: [{ key: "node@22.23.2", name: "node", version: "22.23.2", problem: "no-download", detail: "error sending request" }] } });
  await expect(page.getByText("A tool of the project is missing")).toBeVisible();
  await expect(page.getByText("Node 22.23.2: it could not be downloaded (error sending request).")).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Go on without Node" })).toBeEnabled();
  await shoot(page, "project-tools-missing");

  await change({ status: "started", tools: { tools: [], skipped: [], machineNode: "18.20.4" } });
  const line = () => page.getByLabel("Tools of the project");
  await expect(line()).toHaveText("The repository names no version · Node 18.20.4 of the machine");
  await shoot(page, "project-tools-none");
  // It was resumed after a restart here.
  await expectNoOffer(page);
  await change({ status: "started", tools: { tools: [pnpm], skipped: [{ name: "node", version: "99.0.0" }], machineNode: "18.20.4" } });
  await expect(line()).toHaveText("pnpm 11.25.0 from package.json · without Node 99.0.0 · Node 18.20.4 of the machine");

  await change({ status: "started", tools: { tools: [{ name: "node", version: "22.23.2", source: ".node-version" }, pnpm], skipped: [], machineNode: "18.20.4" } });
  await expect(line()).toHaveText("Node 22.23.2 from .node-version · pnpm 11.25.0 from package.json");
  await page.getByRole("button", { name: "Add a setup command…" }).click();
  const command = page.getByRole("textbox", { name: "Setup command" });
  await expect(command).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Add a setup command…" })).toBeFocused();
  await page.keyboard.press("Enter");
  await command.fill("pnpm install --frozen-lockfile");
  await shoot(page, "project-tools-setup");
  await page.keyboard.press("Enter");
  await expect(command).toHaveCount(0);
  // Octave does not reach a runner here, and says so instead of running anything.
  await expect(page.getByText("Reconnect the original runner.")).toBeVisible();
  await expect(page.getByText("pnpm install --frozen-lockfile")).toBeVisible();
});

test("a launch on a runner offers the install command of the repository, and only takes it when asked", async ({ lab }) => {
  const { instance, page, ids } = await openProject(lab, "setup-offer", ["build-vps"]);
  writeFileSync(join(lab.root, "sample", "package.json"), JSON.stringify({ packageManager: "pnpm@11.25.0" }));
  await instance.controlAgent({ type: "runner-script", id: ids[0]!, builds: [{ ...debian, missing: { native, electron } }], steps: { codex: [], claude: [] } });
  const handoff = await openReadyHandoff(instance);
  const offer = handoff.getByRole("checkbox", { name: "Run pnpm install before the agent starts" });
  await expect(handoff.getByRole("button", { name: "Approve & start" })).toBeEnabled();
  await expect(offer).toHaveCount(0);
  await choose(page, "Runner", "build-vps");
  await expect(offer).not.toBeChecked();
  await expectNoOffer(page);
  await shoot(handoff, "setup-offer-handoff");
  await offer.check();
  const launches = await holdLaunches(instance);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(launches.sent).toEqual([ids[0]]);
  expect(await instance.app.evaluate(() => (globalThis as unknown as { launches: { setupCommand: string | null }[] }).launches[0]!.setupCommand)).toBe("pnpm install");
  await expectNoOffer(page);
});

test("Handoff offers the install command until the person writes one", async ({ lab }) => {
  const { instance, page } = await openProject(lab, "setup-offer-dialog", ["build-vps"]);
  writeFileSync(join(lab.root, "sample", "package.json"), JSON.stringify({ packageManager: "pnpm@11.25.0" }));
  await instance.row("Octave", "Agent diagnostics").click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Discussion menu").click();
  await button("Decisions & brief history").click();
  await button("Edit brief").click();
  await page.getByRole("textbox", { name: "Goal" }).fill("Improve search results");
  await button("Review handoff").click();
  const launch = page.locator(".handoff-modal");
  await choose(page, "Runner", "build-vps");
  const offer = launch.getByRole("checkbox", { name: "Run pnpm install before the agent starts" });
  await offer.check();
  await shoot(launch, "setup-offer-dialog");
  await launch.getByRole("button", { name: /Setup command/ }).click();
  await expect(offer).toHaveCount(0);
});
