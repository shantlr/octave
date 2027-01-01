import { spawnSync } from "node:child_process";
import { parseCLI } from "vitest/node";
import { release, type Cleanup } from "../tests/support/lifetime.ts";
import { useDeveloperGit } from "./developer-git.ts";
import { startPrivateRun } from "./private-run.ts";
import { acquireTestLock } from "./test-lock.ts";
import { reportSleep } from "./test-sleep.ts";

export function runKind(args: string[]) {
  const { filter, options } = parseCLI(["vitest", ...args]);
  if (options.project?.length === 1 && options.project[0] === "fast") return "fast";
  return !options.watch && !filter.length && !options.testNamePattern && !options.exclude?.length && !options.changed && !options.related ? "full" : "focused";
}

export default async function setup() {
  const kind = runKind(process.argv.slice(2));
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

  const steps: Cleanup[] = [];
  try {
    if (full) steps.push(await acquireTestLock("unit"));
    const start = Date.now();
    const run = await startPrivateRun();
    steps.push(run.finish);
    // Vitest starts its workers after this, with the environment of this process.
    Object.assign(process.env, run.env);
    if (kind !== "fast") steps.push(useDeveloperGit() ?? (() => {}));
    steps.push(() => reportSleep(start));
  } catch (error) {
    await release(steps, [error]);
  }
  return () => release(steps);
}
