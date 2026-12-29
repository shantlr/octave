import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AcpConnector } from "../src/connector.ts";
import { startAgent } from "../src/launch.ts";
import { providers } from "../src/providers.ts";
import { fakeAdapter } from "./support.ts";

let folder: string;
let log: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-preparation-")));
  log = join(folder, "log");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Changes how every Node program below the launch begins. Each writes down what it is, so a started adapter would show. */
function launch(whenListing: string, timeout?: number) {
  const hook = join(folder, "hook.cjs");
  writeFileSync(hook, `const isList = process.argv.includes("mcp") && process.argv.includes("list");
    require("node:fs").appendFileSync(${JSON.stringify(log)}, (isList ? "list " : "adapter ") + process.pid + "\\n");
    if (isList) { ${whenListing} }`);
  return startAgent(providers.codex, import.meta.url, folder, { HOME: folder, NODE_OPTIONS: `--require ${JSON.stringify(hook)}` }, timeout === undefined ? {} : { timeout });
}
const started = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
const kinds = () => started().map((line) => line.split(" ")[0]);
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Holds the program up as a slow list does, without an end. */
const hang = "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);";

test("a slow list of servers holds nothing else up, and a stop ends it", async () => {
  const before = performance.now();
  const adapter = launch(hang);
  expect(performance.now() - before).toBeLessThan(1000);
  await vi.waitFor(() => expect(kinds()).toEqual(["list"]), 10_000);
  expect(adapter.pid).toBeUndefined();
  const pid = Number(started()[0]!.split(" ")[1]);
  expect(isAlive(pid)).toBe(true);
  await adapter.stop();
  expect(await adapter.exited).toBe("exited");
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false));
  expect(kinds()).toEqual(["list"]);
});

test.each([
  ["fails", "process.exit(3);", undefined],
  ["says nothing useful", "process.stdout.write('no list'); process.exitCode = 0; process.reallyExit(0);", undefined],
  ["takes too long", hang, 1500],
])("Codex is not started when the list %s", async (_what, whenListing, timeout) => {
  const connector = new AcpConnector({
    folder: join(folder, "agents"),
    isInstalled: () => true,
    start: ({ backendId }) => (backendId === "codex" ? launch(whenListing, timeout) : fakeAdapter({ identity: "account" }).adapter),
  });
  await connector.refreshCatalog();
  expect(connector.catalog.backends.map(({ availability }) => availability)).toEqual([{ status: "available" }, { status: "unavailable", reason: "start-failed" }]);
  expect(kinds()).toEqual(["list"]);
  const [pid] = started().map((line) => Number(line.split(" ")[1]));
  await vi.waitFor(() => expect(isAlive(pid!)).toBe(false));
});

test("what is sent before Codex runs reaches it afterwards", async () => {
  const connector = new AcpConnector({
    folder: join(folder, "agents"),
    isInstalled: () => true,
    start: ({ backendId }) => (backendId === "codex" ? launch("Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);") : fakeAdapter({ identity: "account" }).adapter),
  });
  await connector.refreshCatalog();
  // The real adapter answered. Nobody is signed in, in this home.
  expect(connector.catalog.backends[1]!.availability).toEqual({ status: "unavailable", reason: "signed-out" });
  expect(kinds()).toContain("adapter");
});
