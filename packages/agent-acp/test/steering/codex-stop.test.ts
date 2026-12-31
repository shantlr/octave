import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { discover } from "../../src/capabilities.ts";
import { FakeCodex } from "./fake-codex.ts";
import { start } from "./stand-in.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-codex-stop-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Checks what Codex offers, and says how long the adapter then needed to end. */
async function check(program?: string) {
  const { adapter, provider, folder: home, close } = await start("codex", new FakeCodex(), program);
  let took = Number.NaN;
  const { stop } = adapter;
  adapter.stop = async () => {
    const at = performance.now();
    await stop();
    took = performance.now() - at;
  };
  try {
    return { status: (await discover(provider, adapter, home)).status, took };
  } finally {
    await close(() => adapter.exited);
  }
}

// Guards the patch of the adapter. Its timer for a Codex that hangs went on for 2 seconds after Codex had ended.
test("the adapter ends together with Codex", async () => {
  const { status, took } = await check();
  expect(status).toBe("available");
  expect(took).toBeLessThan(1500);
});

test("a Codex that does not stop by itself is ended, and the adapter with it", async () => {
  const [program, log] = [join(folder, "codex.mjs"), join(folder, "log")];
  writeFileSync(program, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const exit = process.exit;
process.exit = () => {};
setInterval(() => {}, 1000);
appendFileSync(${JSON.stringify(log)}, process.pid + "\\n");
process.on("SIGTERM", () => { appendFileSync(${JSON.stringify(log)}, "terminated\\n"); exit(0); });
await import(${JSON.stringify(join(import.meta.dirname, "bridge.ts"))});
`, { mode: 0o755 });
  const { status, took } = await check(program);
  expect(status).toBe("available");
  expect(existsSync(log)).toBe(true);
  const [pid, how] = readFileSync(log, "utf8").trim().split("\n");
  expect(how).toBe("terminated");
  expect(() => process.kill(Number(pid), 0)).toThrow();
  // The adapter did that. Octave itself waits 5 seconds before it kills everything.
  expect(took).toBeGreaterThan(1500);
  expect(took).toBeLessThan(4500);
}, 20_000);
