import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkPlan } from "../../../tools/check.ts";
import { tryTestLock } from "../../../tools/test-lock.ts";
import { runKind } from "../../../tools/unit-tests.ts";

test("full and integration runs need process inspection and exclusive access", () => {
  expect(runKind(["run"])).toBe("full");
  expect(runKind(["run", "--project", "fast"])).toBe("fast");
  expect(runKind(["run", "--project", "integration"])).toBe("full");
  expect(runKind(["run", "--project", "fast", "--project", "integration"])).toBe("full");
  expect(runKind(["run", "--maxWorkers=6", "--reporter=json"])).toBe("full");
  for (const args of [["-t", "one test"], ["--testNamePattern=one"], ["one.test.ts"], ["--exclude", "one.test.ts"], ["--changed"]]) {
    expect(runKind(["run", ...args])).toBe("focused");
  }
  expect(runKind(["watch"])).toBe("focused");
});

test("Electron runs share access until the last one finishes", () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-runs-"));
  const first = tryTestLock("e2e", folder);
  const second = tryTestLock("e2e", folder);
  try {
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    first!();
    expect(tryTestLock("unit", folder)).toBeUndefined();
    second!();
    tryTestLock("unit", folder)!();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a full run excludes both kinds of run until its process dies", async () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-runs-"));
  const module = new URL("../../../tools/test-lock.ts", import.meta.url);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { tryTestLock } from "${module.href}";
    const release = tryTestLock("unit", process.argv[1]);
    process.send(Boolean(release));
    process.on("message", () => release());
  `, folder], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    const [ready] = await Promise.race([once(child, "message"), exited]);
    expect(ready).toBe(true);
    expect(tryTestLock("unit", folder)).toBeUndefined();
    expect(tryTestLock("e2e", folder)).toBeUndefined();
    child.kill("SIGKILL");
    await exited;
    tryTestLock("unit", folder)!();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    rmSync(folder, { recursive: true, force: true });
  }
});

test("iteration runs only the requested files and one Electron build", () => {
  expect(checkPlan(["a.test.ts", "--scenario", "smoke", "--scenario", "workspace", "--grep", "draft"])).toEqual([
    ["test", "a.test.ts"],
    ["test:e2e", "--scenario", "smoke", "--scenario", "workspace", "--grep", "draft"],
  ]);
  expect(checkPlan(["--scenario", "smoke"])).toEqual([["test:e2e", "--scenario", "smoke"]]);
  expect(checkPlan(["--grep", "fades", "--headed"])).toEqual([["test:e2e", "--grep", "fades", "--headed"]]);
  expect(() => checkPlan([])).toThrow("pnpm check");
  expect(() => checkPlan(["--grep", ""])).toThrow("nonempty");
});

test("finish runs the full suite once before one parallel live batch", () => {
  expect(checkPlan(["--finish"])).toEqual([["lint"], ["typecheck"], ["test"]]);
  expect(checkPlan(["a.test.ts", "--scenario", "smoke", "--finish", "--live", "desktop", "--live", "desktop", "--live", "implementation --auto"])).toEqual([
    ["test", "a.test.ts"], ["test:e2e", "--scenario", "smoke"], ["lint"], ["typecheck"], ["test"], ["live:all", "desktop", "implementation --auto"],
  ]);
  expect(() => checkPlan(["--live", "desktop"])).toThrow("--finish");
  expect(() => checkPlan(["--finish", "--live", "all"])).toThrow("Unknown live check");
});
