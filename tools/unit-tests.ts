import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCLI } from "vitest/node";
import { acquireTestLock } from "./test-lock.ts";

export function runKind(args: string[]) {
  const { filter, options } = parseCLI(["vitest", ...args]);
  if (options.project?.length === 1 && options.project[0] === "fast") return "fast";
  return !options.watch && !filter.length && !options.testNamePattern && !options.exclude?.length && !options.changed && !options.related ? "full" : "focused";
}

export default async function setup() {
  const kind = runKind(process.argv.slice(2));
  if (kind === "fast") return;
  const full = kind === "full";

  // Fail before starting workers when the sandbox blocks process inspection.
  // Individual files that don't need ps can still run in the sandbox.
  if (full && process.platform === "darwin") {
    const pid = String(process.pid);
    const ps = spawnSync("/bin/ps", ["-p", pid], { stdio: "ignore" });
    const cwd = spawnSync("/usr/sbin/lsof", ["-nP", "-a", "-p", pid, "-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 5000 });
    if (ps.status !== 0 || !cwd.stdout?.includes("n/")) {
      throw new Error("The full test suite needs ps and lsof for terminal and worktree tests. Run pnpm test with process inspection allowed.");
    }
  }

  const release = full ? await acquireTestLock("unit") : undefined;
  try {
    const restore = process.platform === "darwin" ? useDeveloperGit() : undefined;
    return () => {
      release?.();
      restore?.();
    };
  } catch (error) {
    release?.();
    throw error;
  }
}

function useDeveloperGit() {
  // Apple's launcher looks up the developer tools on every Git invocation.
  // Resolve it once, without overriding a custom Git or changing other tools.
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
