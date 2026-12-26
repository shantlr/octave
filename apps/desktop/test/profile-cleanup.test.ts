import { mkdtempSync, mkdirSync, readdirSync, utimesSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { profileStatus } from "../../../tools/profile-cleanup.ts";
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
