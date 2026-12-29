import { renameSync } from "node:fs";
import { join } from "node:path";
import { _electron, expect, type ElectronApplication, type Page } from "@playwright/test";
import { test as base } from "../support/electron-test.ts";
import { buildOpenInHost } from "../../apps/desktop/test/open-in-host/build.ts";
import { hostVariable, type HostLaunch } from "../../apps/desktop/test/open-in-host/launch.ts";
import { createHostWorld } from "../../apps/desktop/test/open-in-host/world.ts";
import { electronPath } from "../../tools/launch.ts";
import { testRun } from "../support/test-run.ts";

type World = Awaited<ReturnType<typeof createHostWorld>>;
type HostGlobal = { openInHost: { launches: string[][] } };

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

  get message() { return this.page.getByRole("textbox", { name: "Message" }); }
  get apps() { return this.page.getByRole("group", { name: "Open in" }); }

  select(title: string) { return this.page.getByRole("navigation").getByRole("button", { name: title }).click(); }

  /** Clicks on something that is not a field, as before a shortcut. */
  leaveFields() { return this.page.getByRole("heading", { level: 1 }).click(); }

  launches() { return this.app.evaluate(() => (globalThis as unknown as HostGlobal).openInHost.launches); }

  async screenshot(name: string) {
    const folder = process.env["OCTAVE_SCREENSHOTS"];
    if (folder) await this.page.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
  }
}

const test = base.extend<{ host: Host }, { build: string }>({
  build: [
    async ({}, use, { parallelIndex }) => {
      const folder = join(testRun().build, `open-in-host-${parallelIndex}`);
      await buildOpenInHost(folder);
      await use(folder);
    },
    { scope: "worker" },
  ],
  host: async ({ build }, use) => {
    const { root, headed } = testRun();
    const world = await createHostWorld(root);
    const launch: HostLaunch = { ...world.launch, hidden: !headed, fakeApps: true };
    const env = { ...process.env, [hostVariable]: JSON.stringify(launch) } as Record<string, string>;
    const app = await _electron.launch({ executablePath: electronPath({ hidden: !headed }), args: [join(build, "main.js")], env });
    const electron = app.process();
    try {
      const page = await app.firstWindow();
      page.on("pageerror", (error) => console.error(`Host page: ${error.stack}`));
      await page.getByRole("heading", { level: 1 }).waitFor();
      await use(new Host(app, page, world));
    } finally {
      // Nothing here has to be saved.
      electron.kill("SIGKILL");
      world.remove();
    }
  },
});

test("O is a shortcut only outside of fields, and opens the checkout in another app", async ({ host }) => {
  const { page, world } = host;
  await host.message.pressSequentially("to top");
  await expect(host.message).toHaveValue("to top");
  await expect(host.apps).toBeHidden();

  await host.leaveFields();
  await page.keyboard.press("o");
  await expect(host.apps.getByRole("button", { name: "Finder" })).toBeFocused();
  await host.screenshot("open-in");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(host.apps).toBeHidden();
  expect(await host.launches()).toEqual([["/usr/bin/open", "-a", "/System/Applications/Utilities/Terminal.app", world.bindings.discount.path]]);

  await host.select("Add tax");
  await page.getByRole("button", { name: "Discussion menu" }).click();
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

test("a wrong checkout opens no app", async ({ host }) => {
  const { page, world } = host;
  const { path } = world.bindings.discount;
  // Another checkout at this place is not this one.
  renameSync(path, `${path}-away`);
  renameSync(world.bindings.tax.path, path);
  await host.leaveFields();
  await page.keyboard.press("o");
  await host.apps.getByRole("button", { name: "Finder" }).click();
  await expect(host.apps.getByRole("alert")).toBeVisible();
  expect(await host.launches()).toEqual([]);
});
