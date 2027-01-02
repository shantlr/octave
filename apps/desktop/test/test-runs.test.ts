import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkPlan } from "../../../tools/check.ts";
import { acquireElectronSlot, acquireTestLock, electronCapacity, electronWorkers, queueFolder, tryTestLock } from "../../../tools/test-lock.ts";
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

test("a benchmark can lower the worker limit without exceeding device or suite capacity", () => {
  expect(electronWorkers(undefined, 9)).toBe(6);
  expect(electronWorkers("3", 6)).toBe(3);
  expect(electronWorkers("6", 2)).toBe(2);
  for (const invalid of ["0", "-1", "2.5", "all"]) expect(() => electronWorkers(invalid)).toThrow("--workers");
});

test("Electron capacity respects both CPU and memory with room for at least one test", () => {
  const gib = 1024 ** 3;
  expect(electronCapacity(18, 128 * gib)).toBe(6);
  expect(electronCapacity(18, 8 * gib)).toBe(2);
  expect(electronCapacity(2, 2 * gib)).toBe(1);
});

test("a run that cannot write to the usual queue has one of its own", () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-runs-"));
  try {
    expect(queueFolder(join(folder, "usual"), "/own", "linux")).toBe(join(folder, "usual"));
    chmodSync(folder, 0o500);
    expect(queueFolder(join(folder, "closed", "deep"), "/own", "linux")).toBe("/own");
    // On a Mac a second queue would start more windows at once than the computer can take.
    expect(queueFolder(join(folder, "closed", "deep"), "/own", "darwin")).toBe(join(folder, "closed", "deep"));
  } finally {
    chmodSync(folder, 0o700);
    rmSync(folder, { recursive: true, force: true });
  }
});

test("Electron scenarios share slots across runs even with a full suite queued", async () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-runs-"));
  const run = await acquireTestLock("e2e", folder);
  const full = acquireTestLock("unit", folder);
  try {
    let active = 0;
    let peak = 0;
    await Promise.all(Array.from({ length: 5 }, async () => {
      const release = await acquireElectronSlot(folder, 2);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      release();
    }));
    expect(peak).toBe(2);
  } finally {
    run();
    (await full)();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a killed Electron worker frees its slot for another process", async () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-runs-"));
  const module = new URL("../../../tools/test-lock.ts", import.meta.url);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { acquireElectronSlot } from "${module.href}";
    const release = await acquireElectronSlot(process.argv[1], 1);
    process.on("message", () => release());
    process.send("ready");
  `, folder], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("ready");
    const next = acquireElectronSlot(folder, 1);
    child.kill("SIGKILL");
    await exited;
    (await next)();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    rmSync(folder, { recursive: true, force: true });
  }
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

test.each(["SIGTERM", "SIGKILL"] as const)("a full run excludes both kinds of run until %s", async (signal) => {
  const folder = mkdtempSync(join(tmpdir(), "octave-runs-"));
  const module = new URL("../../../tools/test-lock.ts", import.meta.url);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { acquireTestLock } from "${module.href}";
    const release = await acquireTestLock("unit", process.argv[1]);
    process.send(Boolean(release));
    process.on("message", () => release());
  `, folder], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    const [ready] = await Promise.race([once(child, "message"), exited]);
    expect(ready).toBe(true);
    expect(tryTestLock("unit", folder)).toBeUndefined();
    expect(tryTestLock("e2e", folder)).toBeUndefined();
    const waiting = acquireTestLock("unit", folder);
    child.kill(signal);
    await exited;
    (await waiting)();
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

test("later Electron runs wait behind a full suite and then share access", async () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-runs-"));
  const events: string[] = [];
  const first = await acquireTestLock("e2e", folder);
  const full = acquireTestLock("unit", folder).then((release) => {
    events.push("full");
    return release;
  });
  const readers = Array.from({ length: 4 }, async () => {
    const release = await acquireTestLock("e2e", folder);
    events.push("reader");
    return release;
  });
  try {
    await Promise.resolve();
    expect(events).toEqual([]);
    first();
    const release = await full;
    expect(events).toEqual(["full"]);
    release();
    const releases = await Promise.all(readers);
    expect(events).toHaveLength(5);
    for (const done of releases) done();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test.each(["SIGTERM", "SIGKILL"] as const)("a queued suite cannot block readers after %s", async (signal) => {
  const folder = mkdtempSync(join(tmpdir(), "octave-runs-"));
  const first = await acquireTestLock("e2e", folder);
  const module = new URL("../../../tools/test-lock.ts", import.meta.url);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { acquireTestLock } from "${module.href}";
    const pending = acquireTestLock("unit", process.argv[1]);
    process.send("queued");
    await pending;
  `, folder], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("queued");
    const next = acquireTestLock("e2e", folder);
    child.kill(signal);
    await exited;
    (await next)();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    first();
    rmSync(folder, { recursive: true, force: true });
  }
});
