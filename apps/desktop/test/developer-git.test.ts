import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useDeveloperGit } from "../../../tools/developer-git.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-own-git-")));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});
const git = () => execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();

test.runIf(process.platform === "darwin")("the Git of the developer tools is called without Apple's launcher, until the PATH is put back", () => {
  vi.stubEnv("PATH", "/usr/bin:/bin");
  expect(git()).toBe("/usr/bin/git");
  const restore = useDeveloperGit()!;
  expect(realpathSync(git())).toBe(realpathSync(execFileSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8" }).trim()));
  expect(execFileSync("git", ["--version"], { encoding: "utf8" })).toContain("git version");
  restore();
  expect(process.env["PATH"]).toBe("/usr/bin:/bin");
});

test("a Git that the person installed is used as it is", () => {
  writeFileSync(join(folder, "git"), "#!/bin/sh\n");
  chmodSync(join(folder, "git"), 0o755);
  vi.stubEnv("PATH", `${folder}:/usr/bin:/bin`);
  expect(useDeveloperGit()).toBeUndefined();
  expect(process.env["PATH"]).toBe(`${folder}:/usr/bin:/bin`);
  expect(git()).toBe(join(folder, "git"));
});
