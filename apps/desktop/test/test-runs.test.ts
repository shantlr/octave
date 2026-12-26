import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { tryTestLock } from "../../../tools/test-lock.ts";
import { isFullRun } from "../../../tools/unit-tests.ts";

test("only full runs need process inspection and exclusive access", () => {
  expect(isFullRun(["run"])).toBe(true);
  expect(isFullRun(["run", "--maxWorkers=6", "--reporter=json"])).toBe(true);
  for (const args of [["-t", "one test"], ["--testNamePattern=one"], ["one.test.ts"], ["--exclude", "one.test.ts"], ["--changed"]]) {
    expect(isFullRun(["run", ...args])).toBe(false);
  }
  expect(isFullRun(["watch"])).toBe(false);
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
