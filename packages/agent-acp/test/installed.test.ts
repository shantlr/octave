import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { hasProgram, programFolders } from "../src/installed.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "octave-installed-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Only folders of the made-up person, so what this computer has does not matter. */
const has = (backendId: "claude-code" | "codex", path = "") => hasProgram(backendId, programFolders(path, home).filter((folder) => folder.startsWith(home)));
const add = (folder: string, name: string) => {
  mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, folder, name), "", { mode: 0o755 });
};

test("an agent is found where its installer puts it, as soon as it is there", () => {
  expect(has("claude-code")).toBe(false);
  add(".local/bin", "claude");
  expect(has("claude-code")).toBe(true);
  expect(has("codex")).toBe(false);
  add(".nvm/versions/node/v24.1.0/bin", "codex");
  expect(has("codex")).toBe(true);
});

test("the PATH counts, but not the copies that packages bring along", () => {
  add("tools", "codex");
  add("project/node_modules/.bin", "claude");
  const path = [join(home, "tools"), join(home, "project/node_modules/.bin"), ".", ""].join(":");
  expect(has("codex", path)).toBe(true);
  expect(has("claude-code", path)).toBe(false);
});

test("a folder or a file that cannot run is no agent", () => {
  mkdirSync(join(home, ".local/bin/claude"), { recursive: true });
  add(".bun/bin", "codex");
  chmodSync(join(home, ".bun/bin/codex"), 0o644);
  expect([has("claude-code"), has("codex")]).toEqual([false, false]);
});
