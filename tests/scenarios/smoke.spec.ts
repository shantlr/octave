import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { OctaveBridge } from "@octave/contracts";
import { fixtureIds } from "@octave/core/scenarios";
import { migrations } from "../../packages/core/src/migrations.ts";
import { expect, test } from "../support/lab.ts";
import { expectGone } from "../support/processes.ts";

test("the window shows its profile and closes cleanly", async ({ lab }) => {
  const octave = await lab.open("smoke", { scenario: "empty", createsDatabase: true });
  await expect(octave.page.getByTestId("profile")).toHaveText("smoke");
  await expect(octave.page.getByRole("heading", { name: "Start with a project" })).toBeVisible();
  expect(octave.page.url()).toMatch(/^file:/);
  await octave.quit();
  // The other scenarios start with a prepared database, so this one proves that a new one comes through all migrations.
  const database = new DatabaseSync(join(octave.launch.profile.root, "data", "octave.db"), { readOnly: true });
  expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: migrations.length });
  database.close();
});

test("the page has no access to Node, and only valid commands get through", async ({ lab }) => {
  const octave = await lab.open("bridge");
  const access = await octave.page.evaluate(() => ["require", "process", "module", "ipcRenderer"].filter((name) => name in globalThis));
  expect(access).toEqual([]);

  const summary = await octave.page.evaluate(() => (globalThis as unknown as { octave: { getInstance(): Promise<object> } }).octave.getInstance());
  expect(JSON.stringify(summary)).not.toContain("/");

  const refused = await octave.page.evaluate(() =>
    (globalThis as unknown as { octave: { saveDraft(id: unknown, text: unknown): Promise<unknown> } }).octave.saveDraft({ $ne: "" }, 1).then(
      () => false,
      () => true,
    ),
  );
  expect(refused).toBe(true);
  expect(octave.diagnostics()).toContainEqual(expect.objectContaining({ name: "command.rejected", reason: "payload" }));
  await octave.quit();
});

test("provider keys from the terminal do not reach Octave", async ({ lab }) => {
  process.env["ANTHROPIC_API_KEY"] = "synthetic";
  const octave = await lab.open("environment");
  delete process.env["ANTHROPIC_API_KEY"];
  const names = await octave.app.evaluate(() => Object.keys(process.env));
  expect(names).toContain("PATH");
  expect(names).not.toContain("ANTHROPIC_API_KEY");
  await octave.quit();
});

test("another window cannot use the bridge", async ({ lab }) => {
  const octave = await lab.open("sender");
  const preload = fileURLToPath(new URL("../preload.cjs", octave.page.url()));
  const error = await octave.app.evaluate(async ({ BrowserWindow }, preload) => {
    const trusted = BrowserWindow.getAllWindows().find((each) => !each.webContents.isOffscreen());
    const other = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true } });
    await other.loadURL(trusted!.webContents.getURL());
    const result = await other.webContents.executeJavaScript("octave.getWorkspace().then(() => 'allowed', (error) => error.message)");
    other.destroy();
    return String(result);
  }, preload);
  expect(error).toContain("This page may not send commands");
  await octave.quit();
});

test("the page can reload itself, but cannot go anywhere else", async ({ lab }) => {
  const octave = await lab.open("navigate");
  const address = octave.page.url();
  const go = (script: string) => octave.app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.webContents.executeJavaScript(code), script);
  await go("void (location.href = 'data:text/html,elsewhere')");
  await go("window.open('about:blank') === null").then((isBlocked) => expect(isBlocked).toBe(true));
  await expect(octave.page.getByTestId("profile")).toBeVisible();
  await octave.message.fill("Kept");
  await go("void location.reload()");
  await expect.poll(() => octave.diagnostics().filter(({ name }) => name === "window.ready").length).toBe(2);
  await expect(octave.message).toHaveValue("Kept");
  expect(octave.page.url()).toBe(address);
  await octave.quit();
});

test("Octave does not start without a clear profile", async ({ lab }) => {
  const missing = lab.openAndWait(undefined);
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("No profile was given");

  const { profile, ...rest } = lab.settings("wrong");
  const wrong = lab.openAndWait({ ...rest, profile: { ...profile, id: "someone-else" } });
  expect(wrong.status).toBe(1);
  expect(wrong.stderr).toContain("does not carry the profile ID");
});

test("the resized sidebar stays with its profile", async ({ lab }) => {
  const divider = (octave: Awaited<ReturnType<typeof lab.open>>) => octave.page.getByRole("separator", { name: "Resize sidebar" });
  const first = await lab.open("wide");
  await divider(first).press("ArrowRight");
  await expect(divider(first)).toHaveAttribute("aria-valuenow", "262");
  await first.page.mouse.move(262, 400);
  await first.page.mouse.down();
  await first.page.mouse.move(280, 400);
  await first.page.mouse.move(300, 400);
  await first.page.mouse.up();
  await expect(divider(first)).toHaveAttribute("aria-valuenow", "300");
  await first.quit();

  const again = await lab.open("wide");
  await expect(divider(again)).toHaveAttribute("aria-valuenow", "300");
  const other = await lab.open("narrow");
  await expect(divider(other)).toHaveAttribute("aria-valuenow", "246");
  await Promise.all([again.quit(), other.quit()]);
});

test("a crashed page is replaced, and a crash loop ends", async ({ lab }) => {
  const octave = await lab.open("page-crash");
  await octave.message.fill("Written before the crash");
  const crash = () => octave.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => !window.webContents.isOffscreen())!.webContents.forcefullyCrashRenderer());
  const count = (name: string) => octave.diagnostics().filter((event) => event.name === name).length;

  const replacement = octave.app.waitForEvent("window");
  await crash();
  octave.page = await replacement;
  await expect(octave.message).toHaveValue("Written before the crash");
  await octave.deliver();
  await expect(octave.reply).toContainText("Checkout needs to know");

  await crash();
  await expect.poll(() => count("window.closed")).toBe(2);
  expect(count("window.opened")).toBe(2);
  await octave.app.evaluate(({ app }) => void app.emit("second-instance"));
  await expect.poll(() => count("window.ready")).toBe(3);
  await octave.quit();
});

test("a crashed core stops the text box instead of losing text", async ({ lab }) => {
  const octave = await lab.open("core-crash");
  await octave.message.fill("Saved");
  // A core that dies before it has the text cannot bring it back.
  await expect.poll(() => octave.page.evaluate((id) => (globalThis as unknown as { octave: OctaveBridge }).octave.getDraft(id), fixtureIds.checkout)).toMatchObject({ text: "Saved" });
  await octave.app.evaluate(({ app }) => void process.kill(app.getAppMetrics().find(({ name }) => name === "Octave Core")!.pid, "SIGKILL"));
  await expect(octave.message).not.toBeEditable();
  await expect(octave.page.getByRole("status").filter({ hasText: "Octave stopped working" })).toBeVisible();
  await octave.quit();

  const again = await lab.open("core-crash");
  await expect(again.message).toHaveValue("Saved");
  await again.quit();
});

test("quitting twice still closes the database first", async ({ lab }) => {
  const octave = await lab.open("quit-twice");
  const pids = octave.pids();
  await octave.app.evaluate(({ app }) => {
    setImmediate(() => {
      app.quit();
      app.quit();
    });
  });
  await expectGone(pids);
  expect(octave.diagnostics().map(({ name }) => name)).toContain("core.closed");
});

test("a build without a page fails visibly, and the report covers the failed start", async ({ lab }, info) => {
  const build = join(lab.root, "broken-build");
  cpSync(lab.run.build, build, { recursive: true });
  writeFileSync(join(build, "package.json"), JSON.stringify({ type: "module" }));
  rmSync(join(build, "renderer", "index.html"));

  const result = lab.openAndWait(lab.settings("alone"), build);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("could not load its window");

  await expect(lab.open("broken", { build })).rejects.toThrow();
  const report = readFileSync(lab.report({ title: info.title, file: info.file, testId: info.testId, errors: [] }, { ...lab.run, reports: join(lab.root, "reports") }), "utf8");
  expect(JSON.parse(report).instances).toEqual([expect.objectContaining({ profileId: "broken", events: expect.arrayContaining([expect.objectContaining({ name: "window.load-failed" })]) })]);
});
