import { existsSync, mkdtempSync, mkdirSync, readdirSync, utimesSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { clearIdleCaches, profileStatus, releaseDevBuild } from "../../../tools/profile-cleanup.ts";
import { prepareProfile } from "../src/main/profile.ts";

const base = "old-branch-0123456789";
const id = base + "-review";
let folder: string;
let root: string;
const day = 86_400_000;
const later = () => Date.now() + 15 * day;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-cleanup-")));
  root = join(folder, id);
  prepareProfile({ id, root, kind: "development" });
});
afterEach(() => rmSync(folder, { recursive: true }));

test("only inactive profiles of removed worktrees qualify, including named profiles", () => {
  expect(profileStatus(root, id, [base], later())).toBe("Registered");
  expect(profileStatus(root, id, [], Date.now() + 13 * day)).toBe("Recent");
  expect(profileStatus(root, id, [], later())).toBe("Eligible");
  writeFileSync(join(root, ".keep"), "");
  expect(profileStatus(root, id, [], later())).toBe("Protected");
});

test("personal, linked and malformed folders are excluded", () => {
  const personal = base + "-personal";
  const path = join(folder, personal);
  prepareProfile({ id: personal, root: path, kind: "development" });
  expect(profileStatus(path, personal, [], later())).toBe("Protected");
  symlinkSync(root, join(folder, "link"));
  expect(profileStatus(join(folder, "link"), id, [], later())).toBeUndefined();
  for (const kind of ["personal", "test", "invalid"]) {
    writeFileSync(join(root, "octave-profile.json"), JSON.stringify({ id, kind, format: 1 }));
    expect(profileStatus(root, id, [], later())).toBeUndefined();
  }
});

test("a Chromium lock or implementation data prevents cleanup", () => {
  const lock = join(root, "user-data/SingletonLock");
  symlinkSync("host-123", lock);
  expect(profileStatus(root, id, [], later())).toBe("Locked");
  rmSync(lock);
  mkdirSync(join(root, "data/implementations/worktree"), { recursive: true });
  expect(profileStatus(root, id, [], later())).toBe("Implementations");
});

test("a detached runner protects a profile after the desktop lock is gone", () => {
  const directory = join(root, "data/runners");
  mkdirSync(directory);
  expect(profileStatus(root, id, [], later())).toBe("Eligible");
  writeFileSync(join(directory, "connection.db"), "");
  expect(profileStatus(root, id, [], later())).toBe("Runners");
});

test("a retry can still load the previous dev build until this profile finishes", () => {
  const profile = { id, root, kind: "development" as const };
  const builds = ["aaaaaaaa", "bbbbbbbb", "cccccccc"].map(name => join(folder, id + "-" + name));
  const [previous, current, other] = builds as [string, string, string];
  for (const build of builds) mkdirSync(build);
  const journal = join(root, "data/runners/connection.db");
  mkdirSync(join(root, "data/runners"));
  writeFileSync(journal, "");
  releaseDevBuild(profile, previous);
  expect(existsSync(previous)).toBe(true);
  rmSync(journal);
  releaseDevBuild(profile, current);
  expect(existsSync(previous)).toBe(false);
  expect(existsSync(current)).toBe(false);
  expect(existsSync(other)).toBe(true);
});

test("a profile stays protected while the checkout from a different clone exists", () => {
  writeFileSync(join(root, ".checkout"), folder);
  expect(profileStatus(root, id, [], later())).toBe("Checkout");
});

test("recent writes below an old root extend the grace period", () => {
  const cutoff = new Date(Date.now() - 15 * day);
  writeFileSync(join(root, "data/octave.db"), "updated");
  for (const name of readdirSync(root)) utimesSync(join(root, name), cutoff, cutoff);
  utimesSync(root, cutoff, cutoff);
  expect(profileStatus(root, id, [])).toBe("Recent");
});

function cacheFixture(name = "Cache") {
  const path = join(root, "session", name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "entry"), "cached");
  return path;
}

test("idle cleanup clears only rebuildable Chromium caches and keeps the original retirement date", () => {
  const disposable = ["Cache", "Code Cache", "GraphiteDawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "GPUCache"].map(cacheFixture);
  const retained = ["Local Storage", "IndexedDB", "Cookies", "Service Worker", "SomeOtherCache"].map(cacheFixture);
  for (const file of ["data/octave.db", "data/octave.db-wal", "logs/main.jsonl"]) {
    writeFileSync(join(root, file), "keep");
    retained.push(join(root, file));
  }
  const now = Date.now();
  expect(clearIdleCaches(root, id, [], now + day - 1000)).toBe(0);
  expect(clearIdleCaches(root, id, [], now + day + 1000)).toBe(6);
  expect(disposable.some((path) => existsSync(path))).toBe(false);
  expect(retained.every((path) => existsSync(path))).toBe(true);
  expect(clearIdleCaches(root, id, [], now + 2 * day)).toBe(0);
  expect(profileStatus(root, id, [], now + 14 * day + 1000)).toBe("Eligible");
});

test("registered worktrees retain their data and their idle caches can be rebuilt", () => {
  const cache = cacheFixture();
  const now = Date.now() + 2 * day;
  utimesSync(join(cache, "entry"), new Date(now), new Date(now));
  expect(clearIdleCaches(root, id, [base], now)).toBe(0);
  expect(clearIdleCaches(root, id, [base], now + 2 * day)).toBe(1);
  expect(profileStatus(root, id, [base], now + 30 * day)).toBe("Registered");
});

test("a profile waiting for Trash retains its caches, as do protected, locked and personal profiles", () => {
  cacheFixture();
  expect(clearIdleCaches(root, id, [], later())).toBe(0);
  const now = Date.now() + 2 * day;
  const lock = join(root, "user-data/SingletonLock");
  symlinkSync("host-123", lock);
  expect(clearIdleCaches(root, id, [base], now)).toBe(0);
  rmSync(lock);
  writeFileSync(join(root, ".keep"), "");
  expect(clearIdleCaches(root, id, [base], now)).toBe(0);
  rmSync(join(root, ".keep"));
  writeFileSync(join(root, "octave-profile.json"), JSON.stringify({ format: 1, id, kind: "personal" }));
  expect(clearIdleCaches(root, id, [base], now)).toBe(0);
});

test("cache cleanup never follows a linked session, cache folder or entry", () => {
  const outside = join(folder, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "file"), "keep");
  symlinkSync(outside, join(root, "session/GPUCache"));
  symlinkSync(outside, join(cacheFixture(), "link"));
  const now = Date.now() + 2 * day;
  expect(clearIdleCaches(root, id, [], now)).toBe(1);
  expect(existsSync(join(outside, "file"))).toBe(true);
  renameSync(join(root, "session"), join(root, "original"));
  symlinkSync(outside, join(root, "session"));
  mkdirSync(join(outside, "Cache"));
  expect(clearIdleCaches(root, id, [], now)).toBe(0);
  expect(existsSync(join(outside, "Cache"))).toBe(true);
});
