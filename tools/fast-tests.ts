import { exec, execFile, execFileSync, execSync, fork, spawn, spawnSync } from "node:child_process";
import { afterAll, expect, vi } from "vitest";

// Catch a new process dependency even when it comes through a shared fixture.
vi.mock("node:child_process", { spy: true });
afterAll(() => {
  for (const launch of [exec, execFile, execFileSync, execSync, fork, spawn, spawnSync]) {
    expect(launch, "Tests that launch programs belong in the integration project").not.toHaveBeenCalled();
  }
});
