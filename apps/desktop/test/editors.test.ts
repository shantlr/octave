import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InvalidCommandError, parseCommand, shortPath, type FolderTarget } from "@octave/contracts";
import { describe, expect, test } from "vitest";
import { createEditors } from "../../../tests/support/editors.ts";
import { Editors, type EditorsOptions } from "../src/main/editors.ts";
import { createFolder, createWorld, placeOf } from "./terminal/support.ts";

const repository: FolderTarget = { type: "repository", projectId: "shop", repositoryId: "repo-1" };
const worktree = (discussionId: string): FolderTarget => ({ type: "worktree", discussionId, repositoryId: "repo-1" });

function setup(installed: Parameters<ReturnType<typeof createEditors>["install"]>[0][] = [], more: Partial<EditorsOptions> = {}) {
  const root = createFolder();
  const shop = join(root, "my shop");
  mkdirSync(shop);
  const apps = createEditors(root, ...installed);
  const records: string[] = [];
  const options: EditorsOptions = {
    ...apps.settings,
    file: join(root, "editor.json"),
    findRepository: (projectId, id) => Promise.resolve(projectId === "shop" && id === "repo-1" ? { name: "my shop", path: shop } : null),
    findWorktree: () => Promise.resolve({ status: "unavailable", code: "not-prepared", message: "" }),
    record: (reason) => records.push(reason),
    home: root,
    platform: "darwin",
    startTime: 0,
    ...more,
  };
  return { ...apps, root, shop, records, options, editors: new Editors(options) };
}

test("a page names an editor and what to open, and never a folder or a program", () => {
  const open = { type: "editor.open", editorId: "zed", target: repository };
  expect(parseCommand(open)).toEqual(open);
  expect(parseCommand({ ...open, target: worktree("one") })).toEqual({ ...open, target: worktree("one") });
  const wrong = [
    { ...open, editorId: "finder" },
    { ...open, app: "/evil.app" },
    { ...open, target: { ...repository, path: "/" } },
    { ...open, target: { ...repository, discussionId: "one" } },
    { ...open, target: { type: "folder", repositoryId: "repo-1" } },
    { type: "editor.choose", editorId: "/bin/sh" },
    { type: "repository.place", projectId: "shop", repositoryId: "repo-1" },
  ];
  for (const input of wrong) expect(() => parseCommand(input)).toThrow(InvalidCommandError);
});

test("a path is shortened only below the home folder", () => {
  expect(["/home/me/shop", "/home/me", "/home/mel/shop"].map((path) => shortPath(path, "/home/me"))).toEqual(["~/shop", "~", "/home/mel/shop"]);
});

test("another system has nothing to offer", async () => {
  expect(await setup(["Zed"], { platform: "linux" }).editors.look()).toBeNull();
});

describe.runIf(process.platform === "darwin")("editors", () => {
  test("VS Code comes first, then the first one that is installed, and an app with another ID is not offered", async () => {
    const { editors, install, remove, root } = setup(["WebStorm", "Zed"]);
    expect(await editors.look()).toEqual({ installed: [{ id: "zed", name: "Zed" }, { id: "webstorm", name: "WebStorm" }], current: { id: "zed", name: "Zed" }, home: root });
    install("Cursor", "com.example.not-cursor");
    expect((await editors.look())!.current!.id).toBe("zed");
    install("Visual Studio Code");
    expect((await editors.look())!.current).toEqual({ id: "vscode", name: "VS Code" });
    for (const name of ["Visual Studio Code", "Zed", "WebStorm"] as const) remove(name);
    expect(await editors.look()).toEqual({ installed: [], current: null, home: root });
  });

  test("a choice is kept after a restart and when its editor is gone, and one that cannot be read is none", async () => {
    const { editors, options, remove } = setup(["Visual Studio Code", "Zed"]);
    expect((await editors.choose("zed"))!.current!.name).toBe("Zed");
    remove("Zed");
    const next = await new Editors(options).look();
    expect(next).toMatchObject({ installed: [{ id: "vscode" }], current: { id: "zed", name: "Zed" } });
    for (const text of ["{", "null", '{"editor":"vim"}']) {
      writeFileSync(options.file, text);
      expect((await new Editors(options).look())!.current!.id).toBe("vscode");
    }
  });

  test("a choice that cannot be saved is not taken", async () => {
    const { editors, options } = setup(["Visual Studio Code", "Zed"]);
    mkdirSync(options.file);
    expect(() => editors.choose("zed")).toThrow();
    expect((await editors.look())!.current!.id).toBe("vscode");
  });

  test("each editor gets the folder of the project in its own way, as one argument", async () => {
    const { editors, opened, appOf, shop, records } = setup(["Visual Studio Code", "WebStorm"]);
    expect(await editors.open(repository, "vscode")).toEqual({ status: "opened" });
    expect(await editors.open(repository, "webstorm")).toEqual({ status: "opened" });
    expect(opened()).toEqual([["-a", appOf("Visual Studio Code"), shop], ["-n", "-a", appOf("WebStorm"), "--args", shop]]);
    expect(records).toEqual(["opened-vscode", "opened-webstorm"]);
  });

  test("only the editor that the button named opens, and a missing one is not replaced", async () => {
    const { editors, opened, remove } = setup(["Visual Studio Code", "Zed"]);
    remove("Visual Studio Code");
    expect(await editors.open(repository, "vscode")).toEqual({ status: "refused", reason: "editor-missing", message: "VS Code is not installed any more. Nothing was opened." });
    expect(opened()).toEqual([]);
  });

  test("a missing folder and a repository of another project open nothing", async () => {
    const { editors, opened, shop, records } = setup(["Zed"]);
    rmSync(shop, { recursive: true });
    expect(await editors.open(repository, "zed")).toEqual({ status: "refused", reason: "folder-missing", message: "The folder ~/my shop is not there any more. Nothing was opened." });
    writeFileSync(shop, "a file");
    expect(await editors.open(repository, "zed")).toMatchObject({ reason: "folder-missing" });
    expect(await editors.open({ ...repository, projectId: "other" }, "zed")).toMatchObject({ reason: "folder-missing" });
    expect(opened()).toEqual([]);
    expect(records.join()).not.toContain("shop");
  });

  test("an editor that does not start says so, and can be tried again at once", async () => {
    const { editors, opened, setFailing } = setup(["Zed"], { startTime: 60_000 });
    setFailing(true);
    expect(await editors.open(repository, "zed")).toEqual({ status: "refused", reason: "editor-failed", message: "Zed did not open. Start it once by itself, then try again." });
    setFailing(false);
    expect(await editors.open(repository, "zed")).toEqual({ status: "opened" });
    expect(opened()).toHaveLength(1);
  });

  test("clicks while the editor starts open the folder once, and another folder still opens", async () => {
    const { editors, opened } = setup(["Zed"], { startTime: 300, findRepository: () => Promise.resolve({ name: "tmp", path: "/tmp" }) });
    await Promise.all([editors.open(repository, "zed"), editors.open(repository, "zed")]);
    // The system has answered, and the editor has no window yet.
    await editors.open(repository, "zed");
    expect(opened()).toHaveLength(1);
    await editors.open({ ...repository, repositoryId: "repo-2" }, "zed");
    expect(opened()).toHaveLength(2);
    await expect.poll(() => editors.open(repository, "zed").then(() => opened().length)).toBe(3);
  });

  test("an implementation opens in its worktree, and never in the folder of the person", async () => {
    const world = await createWorld("one", "two");
    const { editors, opened, appOf } = setup(["Zed"], { findWorktree: (discussionId, repositoryId) => world.resolve(placeOf(discussionId, repositoryId)) });
    const [one, two] = world.bindings;
    expect(await editors.open(worktree("one"), "zed")).toEqual({ status: "opened" });
    expect(opened()).toEqual([["-a", appOf("Zed"), one!.path]]);

    expect(await editors.open(worktree("own"), "zed")).toEqual({ status: "refused", reason: "worktree-unavailable", message: "This discussion has no worktree. Nothing was opened." });
    // Another worktree at this place is not this one.
    renameSync(two!.path, `${two!.path}-away`);
    const message = "The worktree of this implementation is missing or is not the expected one. Nothing was opened.";
    expect(await editors.open(worktree("two"), "zed")).toEqual({ status: "refused", reason: "worktree-unavailable", message });
    renameSync(one!.path, two!.path);
    expect(await editors.open(worktree("two"), "zed")).toEqual({ status: "refused", reason: "worktree-unavailable", message });
    expect(opened()).toHaveLength(1);
  });

  test("the folder is checked once more after the core has answered", async () => {
    const world = await createWorld("one");
    const { editors, opened } = setup(["Zed"], {
      findWorktree: async (discussionId, repositoryId) => {
        const place = await world.resolve(placeOf(discussionId, repositoryId));
        return place.status === "ready" ? { ...place, checkout: { ...place.checkout!, path: world.repository } } : place;
      },
    });
    expect(await editors.open(worktree("one"), "zed")).toMatchObject({ status: "refused", reason: "worktree-unavailable" });
    expect(opened()).toEqual([]);
  });

  test("the choice is all that is written", async () => {
    const { editors, options } = setup(["Zed"]);
    await editors.choose("zed");
    expect(readFileSync(options.file, "utf8")).toBe('{"editor":"zed"}');
  });
});
