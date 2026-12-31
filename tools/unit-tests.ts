import { spawnSync } from "node:child_process";
import { parseCLI } from "vitest/node";
import { useDeveloperGit } from "./developer-git.ts";
import { acquireTestLock } from "./test-lock.ts";
import { reportSleep } from "./test-sleep.ts";

export function runKind(args: string[]) {
  const { filter, options } = parseCLI(["vitest", ...args]);
  if (options.project?.length === 1 && options.project[0] === "fast") return "fast";
  return !options.watch && !filter.length && !options.testNamePattern && !options.exclude?.length && !options.changed && !options.related ? "full" : "focused";
}

export default async function setup() {
  const kind = runKind(process.argv.slice(2));
  if (kind === "fast") {
    const start = Date.now();
    return () => reportSleep(start);
  }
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
  const start = Date.now();
  try {
    const restore = useDeveloperGit();
    return () => {
      release?.();
      restore?.();
      reportSleep(start);
    };
  } catch (error) {
    release?.();
    throw error;
  }
}
