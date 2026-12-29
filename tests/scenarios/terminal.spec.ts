import { readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { test as base, _electron, expect, type ElectronApplication, type Page } from "@playwright/test";
import { buildTerminalHost } from "../../apps/desktop/test/terminal-host/build.ts";
import { hostVariable, type HostLaunch } from "../../apps/desktop/test/terminal-host/launch.ts";
import { createHostWorld } from "../../apps/desktop/test/terminal-host/world.ts";
import { git, stateOf } from "../../packages/core/test/worktrees/fixture.ts";
import { electronPath } from "../../tools/launch.ts";
import { expectGone, processTree } from "../support/processes.ts";
import { testRun } from "../support/test-run.ts";

type World = Awaited<ReturnType<typeof createHostWorld>>;
type HostGlobal = { terminalHost: { launches: string[][]; inUse: () => Promise<{ implementationId: string; foreground: string | null }[]> } };

class Host {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly world: World;
  readonly pid: number;
  output = "";

  constructor(app: ElectronApplication, page: Page, world: World) {
    this.app = app;
    this.page = page;
    this.world = world;
    this.pid = app.process().pid!;
    for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (part) => (this.output += part));
  }

  get pane() { return this.page.getByRole("region", { name: "Terminal" }); }
  get rows() { return this.pane.locator(".xterm-rows"); }
  get button() { return this.page.getByRole("button", { name: "Terminal", exact: true }); }
  get message() { return this.page.getByRole("textbox", { name: "Message" }); }
  get apps() { return this.page.getByRole("group", { name: "Open in" }); }

  select(title: string) { return this.page.getByRole("navigation").getByRole("button", { name: title }).click(); }

  async run(command: string) {
    await this.pane.locator(".terminal-screen").click();
    await this.page.keyboard.type(command);
    await this.page.keyboard.press("Enter");
  }

  /** Lines can be cut anywhere, so the comparison ignores where. */
  expectText(text: string, isThere = true) {
    const flat = (value: string) => value.normalize("NFC").replaceAll(/\s/g, "");
    return expect.poll(async () => flat((await this.rows.textContent()) ?? "").includes(flat(text)), { message: `"${text}" in the terminal` }).toBe(isThere);
  }

  /** Clicks on something that is not a field, as before a shortcut. */
  leaveFields() { return this.page.getByRole("heading", { level: 1 }).click(); }

  inUse() { return this.app.evaluate(() => (globalThis as unknown as HostGlobal).terminalHost.inUse()); }
  launches() { return this.app.evaluate(() => (globalThis as unknown as HostGlobal).terminalHost.launches); }

  /** What the person will click in the next question, and the questions so far. */
  answer(response: number) {
    return this.app.evaluate(({ dialog }, choice) => {
      const asked = ((globalThis as unknown as { asked?: string[] }).asked ??= []);
      dialog.showMessageBox = ((options: { message: string }) => {
        asked.push(options.message);
        return Promise.resolve({ response: choice, checkboxChecked: false });
      }) as unknown as typeof dialog.showMessageBox;
    }, response);
  }
  asked() { return this.app.evaluate(() => (globalThis as unknown as { asked?: string[] }).asked ?? []); }

  async screenshot(name: string) {
    const folder = process.env["OCTAVE_SCREENSHOTS"];
    if (folder) await this.page.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
  }
}

const test = base.extend<{ host: Host }, { build: string }>({
  build: [
    async ({}, use, { parallelIndex }) => {
      const folder = join(testRun().build, `terminal-host-${parallelIndex}`);
      await buildTerminalHost(folder);
      await use(folder);
    },
    { scope: "worker" },
  ],
  host: async ({ build }, use) => {
    const { root, headed } = testRun();
    const world = await createHostWorld(root);
    const launch: HostLaunch = { ...world.launch, hidden: !headed, fakeApps: true, shell: { file: "/bin/bash", args: ["--noprofile", "--norc", "-i"] } };
    const env = { ...process.env, PS1: "$ ", BASH_SILENCE_DEPRECATION_WARNING: "1", [hostVariable]: JSON.stringify(launch) } as Record<string, string>;
    const app = await _electron.launch({ executablePath: electronPath({ hidden: !headed }), args: [join(build, "main.js")], env });
    const electron = app.process();
    try {
      const page = await app.firstWindow();
      page.on("pageerror", (error) => console.error(`Host page: ${error.stack}`));
      await page.getByRole("heading", { level: 1 }).waitFor();
      await use(new Host(app, page, world));
    } finally {
      // Tests that quit have done it by now. A kill also ends the shells.
      electron.kill("SIGKILL");
      world.remove();
    }
  },
});

const everyFile = (folder: string): string[] => readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => join(folder, name)).filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());

test("two checkouts have their own terminal, which keeps running while the other one is shown", async ({ host }) => {
  const { page, world } = host;
  const original = stateOf(world.repository);

  await page.keyboard.press("t");
  // At once, while the checkout is still being checked.
  await page.keyboard.type("echo at-once-$((1+1))");
  await page.keyboard.press("Enter");
  await expect(host.pane).toBeVisible();
  await host.expectText("at-once-2");
  await host.run("clear; pwd -P");
  await host.expectText(world.bindings.discount.path);
  await expect(host.pane.getByText(world.bindings.discount.branch)).toBeVisible();
  await host.run("echo discount > only-here.txt; for i in $(seq 1 40); do echo beat-$i; sleep 0.1; done");
  await host.expectText("beat-3");
  await page.keyboard.type("echo typed-ahead-$((40+2))");
  await host.screenshot("01-discount");

  await host.select("Add tax");
  await expect(host.pane).toBeHidden();
  await host.button.click();
  await host.expectText("$");
  await host.run("clear; pwd -P; ls");
  await host.expectText(world.bindings.tax.path);
  await host.expectText("beat-", false);
  await host.expectText("only-here.txt", false);
  await host.screenshot("02-tax");

  await host.select("Add a discount");
  await host.expectText("beat-40");
  await host.pane.locator(".terminal-screen").click();
  await page.keyboard.press("Enter");
  await host.expectText("typed-ahead-42");
  await host.screenshot("03-back-to-discount");

  await host.select("Only an idea");
  await expect(host.button).toBeHidden();
  await page.keyboard.press("t");
  await expect(host.pane).toBeHidden();

  expect(git(world.bindings.discount.path, "status", "--porcelain")).toBe("?? only-here.txt");
  expect(git(world.bindings.tax.path, "status", "--porcelain")).toBe("");
  expect(stateOf(world.repository)).toEqual(original);
});

test("the divider changes the columns, and Ctrl+C interrupts", async ({ host }) => {
  const { page } = host;
  await host.button.click();
  await host.expectText("$");
  const columns = async (label: string) => {
    await host.run(`clear; echo ${label}=$(stty size | cut -d' ' -f2).`);
    await expect(host.rows).toContainText(new RegExp(`${label}=\\d+\\.`));
    return Number(new RegExp(`${label}=(\\d+)\\.`).exec((await host.rows.textContent())!)![1]);
  };
  const before = await columns("before");
  const divider = page.getByRole("separator", { name: "Resize terminal" });
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x, 400);
  await page.mouse.down();
  await page.mouse.move(box.x - 160, 400, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await columns("after")).toBeGreaterThan(before + 15);

  await host.run("sleep 500");
  await expect.poll(async () => (await host.inUse())[0]?.foreground).toBe("sleep");
  await page.keyboard.press("Control+c");
  await host.run("echo interrupted=$?");
  await host.expectText("interrupted=130");
  await host.screenshot("04-interrupted");

  await host.run("clear; seq 1 300");
  await host.expectText("300");
  await host.pane.locator(".terminal-screen").hover();
  const first = async () => Number(/\d{3}/.exec((await host.rows.textContent())!)?.[0]);
  // However far it goes, an event of Playwright counts as one notch of a wheel.
  await expect(async () => {
    await page.mouse.wheel(0, -1000);
    expect(await first()).toBeLessThan(200);
  }).toPass({ intervals: [50] });
});

test("T and O are shortcuts only outside of fields and the terminal", async ({ host }) => {
  const { page, world } = host;
  await host.message.fill("");
  await host.message.pressSequentially("to top");
  await expect(host.message).toHaveValue("to top");
  await expect(host.pane).toBeHidden();
  await expect(host.apps).toBeHidden();

  await host.leaveFields();
  await page.keyboard.press("t");
  await host.expectText("$");
  await page.keyboard.type("echo too-$((1+1))-tot");
  await page.keyboard.press("Enter");
  await host.expectText("too-2-tot");
  await expect(host.pane).toBeVisible();
  await expect(host.apps).toBeHidden();
  await expect(host.button).toHaveAttribute("title", "Hide terminal (T)");
  await page.keyboard.press("Escape");
  await expect(host.pane).toBeVisible();

  await host.message.press("Escape");
  await expect(host.pane).toBeHidden();
  await host.leaveFields();
  await page.keyboard.press("t");
  await host.expectText("$");
  await host.leaveFields();
  await page.keyboard.press("t");
  await expect(host.pane).toBeHidden();
  await page.keyboard.press("o");
  await expect(host.apps.getByRole("button", { name: "Finder" })).toBeFocused();
  await host.screenshot("05-open-in");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(host.apps).toBeHidden();
  expect(await host.launches()).toEqual([["/usr/bin/open", "-a", "/System/Applications/Utilities/Terminal.app", world.bindings.discount.path]]);

  await host.select("Add tax");
  await page.getByRole("button", { name: "Discussion menu" }).click();
  await host.screenshot("06-overflow-menu");
  await page.getByRole("button", { name: "Open in…" }).click();
  await host.apps.getByRole("button", { name: "Finder" }).click();
  await expect(host.apps).toBeHidden();
  expect((await host.launches())[1]).toEqual(["/usr/bin/open", "-a", "/System/Library/CoreServices/Finder.app", world.bindings.tax.path]);
});

test("a list of apps that comes late does not open on another discussion", async ({ host }) => {
  const { page } = host;
  await host.leaveFields();
  await page.evaluate(() => {
    const press = (target: string) => [...(globalThis as never as { document: { querySelectorAll: (name: string) => Iterable<{ textContent: string; click: () => void }> } }).document.querySelectorAll("nav button")].find(({ textContent }) => textContent === target)!.click();
    (globalThis as never as { dispatchEvent: (event: Event) => void }).dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "o" }));
    press("Add tax");
  });
  await expect(page.getByRole("heading", { level: 1, name: "Add tax" })).toBeVisible();
  await page.waitForTimeout(700);
  await expect(host.apps).toBeHidden();
  await page.keyboard.press("o");
  await expect(host.apps.getByRole("button", { name: "Finder" })).toBeFocused();
});

test("a missing or wrong checkout gets no shell and opens no app", async ({ host }) => {
  const { page, world } = host;
  const { path } = world.bindings.discount;
  renameSync(path, `${path}-away`);
  await page.keyboard.press("t");
  await expect(host.pane.getByRole("alert")).toBeVisible();
  await host.screenshot("07-missing-checkout");
  expect(await host.inUse()).toEqual([]);

  // Another checkout at this place is not this one.
  renameSync(world.bindings.tax.path, path);
  await host.pane.getByRole("button", { name: "Check again" }).click();
  await expect(host.pane.getByRole("alert")).toBeVisible();
  await host.leaveFields();
  await page.keyboard.press("o");
  await host.apps.getByRole("button", { name: "Finder" }).click();
  await expect(host.apps.getByRole("alert")).toBeVisible();
  expect(await host.inUse()).toEqual([]);
  expect(await host.launches()).toEqual([]);

  renameSync(path, world.bindings.tax.path);
  renameSync(`${path}-away`, path);
  await page.keyboard.press("Escape");
  await host.pane.getByRole("button", { name: "Check again" }).click();
  await host.expectText("$");
});

test("a busy terminal is asked about before a cleanup, and only its own programs end", async ({ host }) => {
  const { page } = host;
  await host.button.click();
  await host.expectText("$");
  await host.run("sleep 400");
  await host.select("Add tax");
  await host.button.click();
  await host.expectText("$");
  await host.run("sleep 401");
  await expect.poll(async () => (await host.inUse()).map(({ foreground }) => foreground)).toEqual(["sleep", "sleep"]);

  const cleanUp = async () => {
    await page.getByRole("button", { name: "Discussion menu" }).click();
    await page.getByRole("button", { name: "Clean up checkout…" }).click();
  };
  await host.answer(0);
  await cleanUp();
  await expect.poll(() => host.asked()).toEqual(["sleep is still running in the terminal"]);
  expect(await host.inUse()).toHaveLength(2);

  await host.answer(1);
  await cleanUp();
  await expect(page.getByText("The checkout was removed. Its branch stays.")).toBeVisible();
  await expect(host.pane.getByText("The terminal was stopped.")).toBeVisible();
  await host.screenshot("08-cleaned-up");
  await host.pane.getByRole("button", { name: "New terminal" }).click();
  await expect(host.pane.getByRole("alert")).toBeVisible();
  expect((await host.inUse()).map(({ implementationId, foreground }) => [implementationId, foreground])).toEqual([["discount", "sleep"]]);
});

test("a shell that ends is not replaced by itself, and one that runs survives a reload", async ({ host }) => {
  const { page } = host;
  await host.button.click();
  await host.expectText("$");
  await host.run("MARK=same-shell; clear");
  await page.reload();
  await host.button.click();
  await host.expectText("$");
  await host.run("echo $MARK");
  await host.expectText("same-shell");

  await host.run("exit 7");
  await expect(host.pane.getByText("The shell ended with code 7.")).toBeVisible();
  await host.screenshot("09-ended");
  await host.select("Add tax");
  await host.select("Add a discount");
  await expect(host.pane.getByText("The shell ended with code 7.")).toBeVisible();
  expect(await host.inUse()).toEqual([]);
  await host.pane.getByRole("button", { name: "New terminal" }).click();
  await expect(host.pane.getByText("The shell ended")).toBeHidden();
  await host.expectText("$");
  await host.run("echo mark=${MARK:-none}");
  await host.expectText("mark=none");
});

test("quitting asks for a busy terminal, and leaves no process behind", async ({ host }) => {
  await host.button.click();
  await host.expectText("$");
  await host.run("sleep 402");
  await expect.poll(async () => (await host.inUse())[0]?.foreground).toBe("sleep");
  const pids = processTree(host.pid);
  await host.answer(0);
  await host.app.evaluate(({ app }) => app.quit());
  await expect.poll(() => host.asked()).toHaveLength(1);
  expect(await host.inUse()).toHaveLength(1);
  await host.answer(1);
  await host.app.close();
  await expectGone(pids);
});

test("what the terminal shows reaches no transcript, no log and no file of the profile", async ({ host }) => {
  const { page, world } = host;
  await host.message.fill("Please add the discount");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("transcript")).toContainText("Please add the discount");
  await host.leaveFields();
  await page.keyboard.press("t");
  await host.expectText("$");
  await host.run("echo TYPED-by-a-person; echo PRINTED-$((40+2))-by-a-program; no-such-command-XYZZY");
  await host.expectText("PRINTED-42-by-a-program");
  await host.expectText("XYZZY: command not found");
  await expect(page.getByTestId("transcript")).not.toContainText("PRINTED");
  await host.app.close();

  const files = everyFile(world.launch.profile);
  expect(files.map((path) => path.split("/").at(-1))).toEqual(expect.arrayContaining(["terminal.jsonl", "transcript-discussion-discount.jsonl"]));
  const contents = files.map((path) => readFileSync(path, "latin1"));
  expect(contents.some((content) => content.includes("Please add the discount"))).toBe(true);
  for (const secret of ["TYPED-by-a-person", "PRINTED-42", "XYZZY"]) {
    expect(contents.filter((content) => content.includes(secret))).toEqual([]);
    expect(host.output).not.toContain(secret);
  }
  expect(readFileSync(join(world.launch.profile, "logs/terminal.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as object)).toEqual([
    { operation: "terminal.start", outcome: "done" },
    { operation: "terminal.end", outcome: "done", reason: "stopped" },
    { operation: "terminal.stop", outcome: "done" },
  ]);
});
