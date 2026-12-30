import { mkdtemp, readFile, readlink, stat, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { TestingFolder } from "../src/cleanup/testing-folders.ts";
import type { SnapshotFiles } from "../src/runners/command.ts";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "testing-folders-")); });
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

const allowed = () => true;
const bytes = (text: string) => Buffer.from(text).toString("base64");
const files: SnapshotFiles = [["bin/run", "100755", bytes("run")], ["shortcut", "120000", bytes("bin/run")]];

test("refresh replaces the plain files including deletions and retains executable bits and safe links", async () => {
  const folder = new TestingFolder(root, "example", async () => true);
  expect(await folder.update(files, allowed)).toBeUndefined();
  expect(await readlink(join(folder.path, "shortcut"))).toBe("bin/run");
  expect((await stat(join(folder.path, "bin/run"))).mode & 0o100).toBeTruthy();
  expect(await folder.update([["new", "100644", bytes("updated")]], allowed)).toBeUndefined();
  expect(await readFile(join(folder.path, "new"), "utf8")).toBe("updated");
  await expect(stat(join(folder.path, "bin"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await folder.update(null, allowed)).toBeUndefined();
  expect(await folder.exists()).toBe(false);
});

test.each([{ replacement: null }, { replacement: [] as SnapshotFiles }])("preserves edits that arrive during the last check (%j)", async ({ replacement }) => {
  const folder = new TestingFolder(root, "example", async path => {
    if (path.endsWith("previous")) await writeFile(join(path, "extra"), "personal");
    return true;
  });
  await folder.update(files, allowed);
  expect(await folder.update(replacement, allowed)).toBe("edited");
  expect(await readFile(join(folder.path, "extra"), "utf8")).toBe("personal");
});

test("restores the original when a program resumes or a discussion reopens", async () => {
  let checks = 0;
  const folder = new TestingFolder(root, "example", async () => ++checks === 1);
  await folder.update(files, allowed);
  expect(await folder.update(null, allowed)).toBe("busy");
  const ready = new TestingFolder(root, "example", async () => true);
  expect(await ready.update(null, () => false)).toBe("busy");
  expect(await readFile(join(folder.path, "shortcut"), "utf8")).toBe("run");
});

test("rejects escaping paths and links without changing the last good copy", async () => {
  const folder = new TestingFolder(root, "example", async () => true);
  await folder.update(files, allowed);
  for (const name of ["../file", "/file", ".git/config"]) {
    expect(await folder.update([[name, "100644", bytes("x")]], allowed)).toBe("unsupported");
  }
  expect(await folder.update([["link", "120000", bytes("../outside")]], allowed)).toBe("unsupported");
  expect(await readFile(join(folder.path, "shortcut"), "utf8")).toBe("run");
});
