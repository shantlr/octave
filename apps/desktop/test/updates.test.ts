import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { UpdateState } from "@octave/contracts";
import { updateCheckout } from "../../../tests/support/update-demo.ts";
import { replaceApp } from "../../../tools/update-app.ts";
import { parseLaunch } from "../src/main/launch.ts";
import { readUpdate, writeUpdate, type UpdateRecord } from "../src/main/update-record.ts";
import { Updates } from "../src/main/updates.ts";
import { updateHint } from "../src/renderer/updates/update-words.ts";

let folder: string;
let demo: ReturnType<typeof updateCheckout>;
let file: string;
const opened: Updates[] = [];
/** Above the highest process ID of macOS and Linux. */
const deadPid = 2 ** 30;

beforeEach(() => {
  vi.stubEnv("SHELL", "/bin/sh");
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-updates-")));
  demo = updateCheckout(join(folder, "checkout"));
  file = join(folder, "update.json");
});
afterEach(async () => {
  for (const step of ["building", "verifying", "restarting", "end"] as const) demo.go(step);
  if (demo.hasStarted()) await vi.waitFor(() => expect(existsSync(file)).toBe(false), 10_000);
  for (const updates of opened.splice(0)) updates.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

function open(revision = demo.installed) {
  const states: UpdateState[] = [];
  const updates = new Updates({ checkout: demo.checkout, revision, file, logPath: join(folder, "update.log"), onChange: (state) => states.push(state) });
  opened.push(updates);
  return { updates, states };
}
const compare = async (revision?: string) => (await open(revision).updates.look()).comparison;
const record = (phase: "building" | "restarting", pid: number, revision = demo.main): UpdateRecord => ({ phase, pid, revision });

test("the comparison names what main has and the installed build does not", async () => {
  expect(await compare()).toMatchObject({ installed: demo.installed, main: demo.main, relation: "ahead", ahead: 2, problem: null });
  expect((await compare()).commits.map(({ subject }) => subject)).toEqual(["Use the custom select", "Improve session titles"]);
  expect(await compare(demo.main.slice(0, 10))).toMatchObject({ relation: "same", ahead: 0, commits: [] });

  demo.git("checkout", "--quiet", "-b", "topic", demo.installed);
  const other = demo.commit("Elsewhere");
  demo.git("checkout", "--quiet", "main");
  expect(await compare(other)).toMatchObject({ relation: "different", commits: [] });
  expect(await compare("0123456789")).toMatchObject({ relation: "different", commits: [] });
  demo.git("merge", "--quiet", "--no-ff", "-m", "Merge topic", "topic");
  expect((await compare()).commits.map(({ subject }) => subject)).not.toContain("Merge topic");
});

test("the shortcut counts the commits when it can, and is gone when there is nothing to do", () => {
  const comparison = { installed: "a", main: "b", relation: "ahead" as const, ahead: 3, commits: [], problem: null };
  const idle = { status: "idle" } as const;
  expect(updateHint(idle, comparison)).toBe("Update available · 3 commits");
  expect(updateHint(idle, { ...comparison, ahead: 1 })).toBe("Update available · 1 commit");
  expect(updateHint(idle, { ...comparison, ahead: 0 })).toBe("Update available");
  expect(updateHint(idle, { ...comparison, relation: "different", ahead: 0 })).toBe("Update available");
  expect(updateHint({ status: "failed", message: "Broken", hasLog: true }, comparison)).toBe("Update available · 3 commits");
  expect(updateHint(idle, { ...comparison, relation: "same", ahead: 0 })).toBeUndefined();
  expect(updateHint(idle, { ...comparison, main: null })).toBeUndefined();
  expect(updateHint(idle, undefined)).toBeUndefined();
  expect(updateHint({ status: "running", phase: "building", revision: "b" }, comparison)).toBeUndefined();
});

test("a checkout that cannot be built says why, and nothing starts", async () => {
  writeFileSync(join(demo.checkout, "package.json"), "{}");
  expect((await compare()).problem).toContain("uncommitted changes");
  const { updates } = open();
  await updates.start();
  expect(updates.state).toMatchObject({ status: "failed", message: expect.stringContaining("uncommitted changes") });
  demo.git("checkout", "--quiet", "--", ".");
  demo.git("checkout", "--quiet", "-b", "topic");
  expect((await compare()).problem).toContain("not on main");
  demo.git("branch", "--quiet", "-D", "main");
  expect(await compare()).toMatchObject({ main: null, problem: expect.stringContaining("no main branch") });
  rmSync(demo.checkout, { recursive: true });
  expect(await compare()).toMatchObject({ main: null, problem: expect.stringContaining("no longer there") });
  mkdirSync(join(demo.checkout, "steps"), { recursive: true });
  expect(demo.hasStarted()).toBe(false);
});

test("one rebuild at a time goes through its phases, with a clean environment", async () => {
  vi.stubEnv("OCTAVE_LAUNCH", "private");
  vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
  const { updates, states } = open();
  await Promise.all([updates.start(), updates.start()]);
  await updates.start();
  await vi.waitFor(() => expect(demo.hasStarted()).toBe(true), 10_000);
  for (const step of ["building", "verifying", "restarting"] as const) {
    demo.go(step);
    await vi.waitFor(() => expect(updates.state).toMatchObject({ status: "running", phase: step, revision: demo.main }), 5000);
  }
  expect(states.map((state) => state.status === "running" && state.phase)).toEqual(["preparing", "building", "verifying", "restarting"]);
  const environment = JSON.parse(readFileSync(join(demo.checkout, "steps/environment.json"), "utf8")) as Record<string, string>;
  expect(environment).toMatchObject({ OCTAVE_UPDATE_FILE: file });
  // pnpm would move the modules of the checkout to another layout.
  expect(environment["CI"]).toBe(process.env["CI"]);
  expect(environment).not.toHaveProperty("OCTAVE_LAUNCH");
  expect(environment).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
  expect(readFileSync(join(folder, "update.log"), "utf8")).toContain("Started");
});

test("a program that ends early is a failure of its phase, and another try works", async () => {
  demo.git("rm", "--quiet", "update.mjs");
  demo.commit("Break the build");
  const { updates } = open();
  await updates.start();
  await vi.waitFor(() => expect(updates.state).toMatchObject({ status: "failed", message: expect.stringContaining("dependencies could not be installed") }), 10_000);
  expect(existsSync(file)).toBe(false);
  demo.git("revert", "--no-edit", "HEAD");
  await updates.start();
  expect(updates.state).toMatchObject({ status: "running" });
  await vi.waitFor(() => expect(demo.hasStarted()).toBe(true), 10_000);
});

test("an app that opens during an update follows it, and the new one knows that it is the result", async () => {
  writeUpdate(file, record("building", process.pid));
  expect(open().updates.state).toMatchObject({ status: "running", phase: "building" });

  writeUpdate(file, record("restarting", process.pid));
  expect(open().updates.state.status).toBe("running");
  const result = open(demo.main.slice(0, 10)).updates;
  expect(result.state.status).toBe("restarted");
  // The next update is another program.
  writeUpdate(file, record("building", process.ppid));
  await vi.waitFor(() => expect(result.state).toMatchObject({ status: "running", phase: "building" }), 5000);
  rmSync(file);
});

test("a failure is told once, also when its program is gone", async () => {
  writeUpdate(file, { phase: "failed", message: "Octave stayed open." });
  expect(open().updates.state).toEqual({ status: "failed", message: "Octave stayed open.", hasLog: true });
  expect(open().updates.state).toEqual({ status: "idle" });
  writeUpdate(file, record("building", deadPid));
  expect(open().updates.state).toMatchObject({ status: "failed", message: expect.stringContaining("The build failed") });
  writeFileSync(file, "{");
  expect(readUpdate(file)).toBeUndefined();
  expect(open().updates.state).toEqual({ status: "idle" });
  writeUpdate(join(folder, "missing", "update.json"), record("building", 1));
  expect(existsSync(join(folder, "missing"))).toBe(false);
});

test("a new app that cannot take its place or open gives it back to the previous one", () => {
  const paths = { incoming: join(folder, "incoming"), installed: join(folder, "installed"), previous: join(folder, "previous") };
  writeFileSync(paths.installed, "old");
  expect(() => replaceApp(paths, () => {})).toThrow();
  expect(readFileSync(paths.installed, "utf8")).toBe("old");
  writeFileSync(paths.incoming, "new");
  expect(() => replaceApp(paths, () => { throw new Error("It did not open"); })).toThrow("It did not open");
  expect(readFileSync(paths.installed, "utf8")).toBe("old");
  replaceApp(paths, () => {});
  expect(readFileSync(paths.installed, "utf8")).toBe("new");
  expect(readFileSync(paths.previous, "utf8")).toBe("old");
});

test("only a test can name the source of an update", () => {
  const launch = (kind: string) => JSON.stringify({ profile: { id: "a", root: "/a", kind }, launchId: "b", branch: "", scenario: "empty", hidden: true, updates: { checkout: "/c", revision: "d" } });
  expect(parseLaunch(launch("test")).updates).toEqual({ checkout: "/c", revision: "d" });
  expect(() => parseLaunch(launch("development"))).toThrow("update setting");
});
