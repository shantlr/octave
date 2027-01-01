import { existsSync } from "node:fs";
import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { expect, test } from "vitest";
import { lifetime, release, stopChild } from "../../../tests/support/lifetime.ts";

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function launch(phase: string) {
  const worker = fork(new URL("./interrupt-worker.ts", import.meta.url), [phase], { execArgv: [] });
  const ready = once(worker, "message", { signal: AbortSignal.timeout(10000) }).then(([message]) => message as { root: string; helper: number; pids: number[]; ports: number[] });
  return { worker, ready };
}

test.each(["setup", "ready"])("worker death during %s releases fixtures within ten seconds", async (phase) => {
  const run = launch(phase);
  const cleanup = [() => stopChild(run.worker)];
  const errors: unknown[] = [];
  try {
    const control = launch("ready");
    cleanup.push(() => stopChild(control.worker));
    const [owned, other] = await Promise.all([run.ready, control.ready]);
    expect(owned.pids.every(alive)).toBe(true);
    const deadline = Date.now() + 10000;
    await stopChild(run.worker);
    await expect.poll(() => owned.pids.filter(alive), { timeout: 10000 }).toEqual([]);
    for (const port of owned.ports) {
      const probe = createServer();
      try {
        probe.listen(port, "127.0.0.1");
        await once(probe, "listening");
      } finally {
        await probe[Symbol.asyncDispose]();
      }
    }
    await expect.poll(() => alive(owned.helper) || existsSync(owned.root), { timeout: Math.max(1, deadline - Date.now()) }).toBe(false);
    expect(Date.now()).toBeLessThan(deadline);
    expect(existsSync(other.root)).toBe(true);
    expect(other.pids.every(alive)).toBe(true);
    const done = once(control.worker, "exit", { signal: AbortSignal.timeout(10000) });
    control.worker.send("finish");
    expect((await done)[0]).toBe(0);
    await expect.poll(() => [...other.pids, other.helper].filter(alive)).toEqual([]);
    expect(existsSync(other.root)).toBe(false);
  } catch (error) {
    errors.push(error);
  } finally {
    await release(cleanup, errors);
  }
});

test("cleanup attempts every step and keeps the original error", async () => {
  const original = Error("setup");
  const failed = Error("close");
  let finished = false;
  await expect(release([() => { throw failed; }, () => { finished = true; }], [original])).rejects.toMatchObject({ errors: [original, failed] });
  expect(finished).toBe(true);
});

test("a late client rejects another run even on a reused port", async () => {
  const first = await lifetime();
  const cleanup = [first.close];
  try {
    const second = await lifetime();
    cleanup.push(second.close);
    const stale = first.node.replace(String(first.port), String(second.port));
    const client = spawn(process.execPath, ["-e", stale]);
    try {
      expect((await once(client, "exit", { signal: AbortSignal.timeout(3000) }))[0]).toBe(1);
    } finally {
      await stopChild(client);
    }
  } finally {
    await release(cleanup);
  }
});
