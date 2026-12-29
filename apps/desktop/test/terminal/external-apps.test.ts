import { mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, test } from "vitest";
import { ExternalApps } from "../../src/main/terminal/external-apps.ts";
import { createWorld } from "./support.ts";

const ids: Record<string, string> = { "Finder.app": "com.apple.finder", "Terminal.app": "com.apple.Terminal", "Visual Studio Code.app": "com.microsoft.VSCode", "Cursor.app": "com.example.not-cursor", "WebStorm.app": "com.jetbrains.WebStorm", "Zed.app": "dev.zed.Zed" };

/** Empty folders stand for the apps, and launches are only written down. */
async function createApps(...installed: string[]) {
  const world = await createWorld("one");
  const folder = join(world.folder, "Applications");
  mkdirSync(folder);
  for (const name of installed) mkdirSync(join(folder, name));
  const launches: string[][] = [];
  const options = {
    resolve: world.resolveImplementation,
    folders: [folder],
    platform: "darwin" as const,
    readBundleId: (app: string) => Promise.resolve(ids[basename(app)]),
    launch: (file: string, args: string[]) => {
      launches.push([file, ...args]);
      return Promise.resolve();
    },
  };
  return { ...world, folder, launches, options, apps: new ExternalApps(options), path: world.bindings[0]!.path };
}

describe.runIf(process.platform === "darwin")("external apps", () => {
  test("only installed apps are offered, and one with a wrong ID is not", async () => {
    const { apps } = await createApps("Visual Studio Code.app", "Cursor.app", "WebStorm.app");
    expect((await apps.list()).map(({ name }) => name)).toEqual(["Finder", "Terminal", "Visual Studio Code", "WebStorm"]);
  });

  test("each app gets the checkout in its own way, as one argument", async () => {
    const { apps, launches, folder, path } = await createApps("Visual Studio Code.app", "WebStorm.app");
    for (const id of ["finder", "terminal-app", "vscode", "webstorm"] as const) expect(await apps.open("one", id)).toEqual({ status: "opened" });
    expect(path).toContain(" ");
    expect(launches).toEqual([
      ["/usr/bin/open", "-a", "/System/Library/CoreServices/Finder.app", path],
      ["/usr/bin/open", "-a", "/System/Applications/Utilities/Terminal.app", path],
      ["/usr/bin/open", "-a", join(folder, "Visual Studio Code.app"), path],
      ["/usr/bin/open", "-n", "-a", join(folder, "WebStorm.app"), "--args", path],
    ]);
  });

  test("an app that is gone since the menu opened is named", async () => {
    const { apps, launches, folder } = await createApps("Zed.app");
    expect((await apps.list()).at(-1)).toEqual({ id: "zed", name: "Zed" });
    rmSync(join(folder, "Zed.app"), { recursive: true });
    expect(await apps.open("one", "zed")).toEqual({ status: "not-installed", message: "Zed is not installed on this Mac any more." });
    expect(launches).toEqual([]);
  });

  test("nothing opens without the right checkout, and never the original", async () => {
    const { apps, launches, options, bindings, repository, path } = await createApps();
    expect(await apps.open("other", "finder")).toMatchObject({ status: "unavailable" });
    const wrong = new ExternalApps({ ...options, resolve: () => Promise.resolve({ status: "ready", binding: { ...bindings[0]!, path: repository } }) });
    expect(await wrong.open("one", "finder")).toMatchObject({ status: "unavailable" });
    rmSync(path, { recursive: true });
    expect(await apps.open("one", "finder")).toMatchObject({ status: "unavailable" });
    expect(launches).toEqual([]);
  });

  test("an app that does not start is reported without details", async () => {
    const { options } = await createApps();
    const records: unknown[] = [];
    const apps = new ExternalApps({ ...options, record: (event) => records.push(event), launch: () => Promise.reject(new Error("/private/path")) });
    expect(await apps.open("one", "finder")).toEqual({ status: "failed", message: "Finder did not open. Start it once by itself, then try again." });
    expect(records).toEqual([{ operation: "open-in", outcome: "failed", reason: "finder" }]);
  });

  test("another system has nothing to offer", async () => {
    const { options } = await createApps("Zed.app");
    expect(await new ExternalApps({ ...options, platform: "linux" }).list()).toEqual([]);
  });
});
