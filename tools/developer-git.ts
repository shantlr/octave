import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Apple's launcher looks up the developer tools on every Git invocation. This resolves it once, for everything that a test run
 * starts, without overriding a custom Git or changing other tools. Returns what puts the PATH back.
 */
export function useDeveloperGit() {
  if (process.platform !== "darwin") return;
  const which = spawnSync("/usr/bin/which", ["git"], { encoding: "utf8" });
  if (which.stdout?.trim() !== "/usr/bin/git") return;
  const found = spawnSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8" });
  const git = found.stdout?.trim();
  if (found.status !== 0 || !git || git === "/usr/bin/git") return;

  const path = process.env["PATH"]!;
  const bin = mkdtempSync(join(tmpdir(), "octave-git-"));
  symlinkSync(git, join(bin, "git"));
  process.env["PATH"] = `${bin}:${path}`;
  return () => {
    process.env["PATH"] = path;
    rmSync(bin, { recursive: true, force: true });
  };
}
