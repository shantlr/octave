import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stopChild, temporaryFolder } from "../../../tests/support/lifetime.ts";
import { repositoryRoot } from "../../../tools/launch.ts";
import { holding, recoverRuns, startPrivateRun } from "../../../tools/private-run.ts";
import { createOwned, keepEvidence, recordFile, removeRun, runFolderVariable, saveRecord, trackedFolder, type RunRecord } from "../../../tools/run-folders.ts";
import { acquireBuild, holdBuild } from "../../../tools/test-build.ts";
import { acquireTestLock, tryTestLock } from "../../../tools/test-lock.ts";

let folder: string;
let records: string;
let outside: string;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-private-run-")));
  records = join(folder, "records");
  outside = join(folder, "outside");
  mkdirSync(outside);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const left = () => (existsSync(records) ? readdirSync(records) : []);

interface Said {
  launcher: number;
  helper: number;
  root: string;
  short: string;
  program: number;
  tracked: string;
  fixture: string;
}

async function launch() {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "private-run-worker.ts"), "launcher", records, outside], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const said = {} as Said;
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => { errors += text; });
  const lines = createInterface({ input: child.stdout });
  const ready = new Promise<void>((resolve, reject) => {
    lines.on("line", (line) => {
      Object.assign(said, JSON.parse(line));
      if (said.fixture) resolve();
    });
    child.once("exit", () => reject(new Error(`The launcher ended: ${errors}`)));
  });
  await ready;
  const places = [said.root, said.short, said.tracked];
  return { child, said, places, errors: () => errors, stop: () => stopAll(child, said) };
}

async function stopAll(child: ChildProcess, { program, helper }: Said) {
  await stopChild(child);
  for (const pid of [program, helper]) if (alive(pid)) process.kill(pid, "SIGKILL");
}

const gone = (run: Awaited<ReturnType<typeof launch>>, timeout = 15_000) =>
  vi.waitFor(() => expect({ processes: [run.said.program, run.said.helper].filter(alive), places: run.places.filter(existsSync) }).toEqual({ processes: [], places: [] }), { timeout, interval: 100 });

test.each([["SIGTERM", "launcher"], ["SIGKILL", "launcher"], ["SIGKILL", "program"]] as const)("%s to the %s removes everything of that run and nothing of another", async (signal, role) => {
  const peer = await launch();
  const run = await launch();
  try {
    for (const path of run.places) expect(existsSync(path)).toBe(true);
    if (signal === "SIGTERM") {
      // The program of this test ignores it, and a real one ends its programs first.
      process.kill(run.said.launcher, signal);
      process.kill(run.said.program, "SIGKILL");
    } else process.kill(run.said[role], signal);
    await gone(run);
    await vi.waitFor(() => expect(run.child.exitCode ?? run.child.signalCode).not.toBeNull());
    for (const path of peer.places) expect(existsSync(path)).toBe(true);
    expect([peer.said.launcher, peer.said.program, peer.said.helper].every(alive)).toBe(true);
    // Only the record and the lock of the other one.
    expect(left().every((name) => name.startsWith(JSON.parse(readFileSync(join(records, left().find((file) => file.endsWith(".json"))!), "utf8")).token))).toBe(true);
    // Another run that looks for leftovers leaves it alone as well.
    expect(recoverRuns(records)).toEqual([]);
    expect(existsSync(peer.said.root)).toBe(true);
  } finally {
    process.kill(peer.said.program, "SIGKILL");
    await gone(peer);
    await run.stop();
  }
});

test("without its helper, the record is enough for the next run", async () => {
  const run = await launch();
  process.kill(run.said.helper, "SIGKILL");
  process.kill(run.said.launcher, "SIGKILL");
  await vi.waitFor(() => expect([run.said.program, run.said.launcher].filter(alive)).toEqual([]), { timeout: 10_000 });
  for (const path of run.places) expect(existsSync(path)).toBe(true);
  // The fixture has a helper of its own, which also works in there.
  await vi.waitFor(() => expect(recoverRuns(records).join()).toMatch(/^Removed what the run of/), { timeout: 15_000, interval: 500 });
  expect(run.places.filter(existsSync)).toEqual([]);
  expect(left()).toEqual([]);
  expect(recoverRuns(records)).toEqual([]);
});

test("a program that is busy from its first moment runs to its end", async () => {
  const run = await startPrivateRun({ records });
  // Longer than a program has to find the run that started it.
  expect(await run.run(["-e", "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5500); setTimeout(() => process.exit(7), 100)"])).toBe(7);
  await run.finish();
  expect(existsSync(run.root)).toBe(false);
});

test("what is still in use stays with its record, and goes once it is idle", async () => {
  const run = await startPrivateRun({ records, looks: [0, 200] });
  // Nobody told the run about this one, and it does not end with it.
  const stray = spawn("/bin/sleep", ["60"], { cwd: run.env["TMPDIR"]!, detached: true, stdio: "ignore" });
  try {
    await once(stray, "spawn");
    await expect(run.finish()).rejects.toThrow("Something still uses");
    expect(existsSync(run.root)).toBe(true);
    expect(left().filter((name) => name.endsWith(".json"))).toHaveLength(1);
    expect(recoverRuns(records).join()).toContain("Something still uses");
    expect(existsSync(run.root)).toBe(true);
    await stopChild(stray);
    expect(recoverRuns(records)).toHaveLength(1);
    expect(existsSync(run.root)).toBe(false);
    expect(left()).toEqual([]);
  } finally {
    await stopChild(stray);
  }
});

test("a fixture that kept its folder keeps it after the run as well", async () => {
  const run = await startPrivateRun({ records });
  for (const [name, value] of Object.entries(run.env)) vi.stubEnv(name, value);
  const fixture = await temporaryFolder();
  writeFileSync(join(fixture.root, "evidence.txt"), "sample");
  writeFileSync(join(run.root, "other.txt"), "sample");
  const failure = new Error("It did not stop");
  await expect(fixture.finish([() => { throw failure; }])).rejects.toBe(failure);
  await run.finish();
  expect(readFileSync(join(fixture.root, "evidence.txt"), "utf8")).toBe("sample");
  expect(existsSync(join(run.root, "other.txt"))).toBe(false);
  // No later run takes it either, until the person has deleted it.
  expect(recoverRuns(records)).toEqual([]);
  expect(recoverRuns(records, { tellsKept: true }).join()).toContain(fixture.root);
  expect(existsSync(fixture.root)).toBe(true);
  rmSync(fixture.root, { recursive: true });
  expect(recoverRuns(records)).toHaveLength(1);
  expect(existsSync(run.root)).toBe(false);
});

test("when the private folder cannot be made, nothing starts, everything is given back, and the next try works", async () => {
  const locks = join(folder, "locks");
  const source = join(folder, "source");
  mkdirSync(join(source, "packages/sample/src"), { recursive: true });
  writeFileSync(join(source, "packages/sample/src/index.ts"), "");
  const plan = { root: source, folder: join(folder, "builds"), node: process.version, build: async (path: string) => {
    mkdirSync(path, { recursive: true });
    return [];
  } };
  let build: string | undefined;
  const started: string[] = [];
  const attempt = () => holding(async (hold) => {
    hold(await acquireTestLock("e2e", locks));
    const used = await acquireBuild(plan, () => {});
    build = used.path;
    hold(used.release);
    const run = await startPrivateRun({ records });
    hold(run.finish);
    started.push(run.root);
    return run.run(["-e", "process.exit(7)"]);
  });
  const isFree = () => {
    const unit = tryTestLock("unit", locks);
    unit?.();
    return unit !== undefined;
  };

  const usual = process.env["TMPDIR"];
  vi.stubEnv("TMPDIR", join(folder, "missing"));
  await expect(attempt()).rejects.toThrow("could not be prepared, so nothing was started");
  expect(started).toEqual([]);
  expect(left().filter((name) => name.endsWith(".json"))).toEqual([]);
  expect(isFree()).toBe(true);
  // Still there, and nobody uses it.
  holdBuild(build!)();

  vi.stubEnv("TMPDIR", usual);
  await expect(attempt()).resolves.toBe(7);
  expect(started).toHaveLength(1);
  expect(existsSync(started[0]!)).toBe(false);
  expect(isFree()).toBe(true);
});

test("the Electron tests say so too, and do not fall back to another folder", () => {
  // Its own home, so that it neither waits for the other runs of this computer nor sees their files.
  const home = join(folder, "home");
  mkdirSync(home);
  const { status, stderr, stdout } = spawnSync(process.execPath, ["tools/e2e.ts", "--scenario", "smoke"], { cwd: repositoryRoot, encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: home, TMPDIR: join(folder, "missing") } });
  expect(status).toBe(1);
  expect(stderr).toContain("could not be prepared, so nothing was started");
  expect(stdout).toBe("");
  const unlock = tryTestLock("unit", join(home, "Library", "Application Support", "Octave Development"));
  expect(unlock).toBeDefined();
  unlock!();
});

test("every step of the cleanup is tried, and the first error stays the first", async () => {
  const [first, second] = [new Error("test"), new Error("lock")];
  const done: string[] = [];
  await expect(holding(async (hold) => {
    hold(() => { throw second; });
    hold(() => void done.push("build"));
    throw first;
  })).rejects.toMatchObject({ errors: [first, second], cause: first });
  expect(done).toEqual(["build"]);
});

/** A run without any process, as it is after everything was killed. */
function abandoned() {
  const token = `sample-${Math.random()}`;
  const root = createOwned(outside, "run-", token);
  const record: RunRecord = { token, startedAt: "earlier", folders: [root] };
  const remove = () => removeRun(record, () => {});
  return { root: root.path, token, record, remove };
}

test("worktrees with links to shared dependencies go, and the dependencies stay", () => {
  const { root, remove } = abandoned();
  const shared = join(folder, "node_modules", "sample");
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, "index.js"), "sample");
  for (const fixture of ["first", "second"]) {
    const repository = join(root, fixture, "repository");
    mkdirSync(join(repository, "packages/one"), { recursive: true });
    writeFileSync(join(repository, "packages/one/index.ts"), "");
    symlinkSync("packages/one", join(repository, "link"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repository, stdio: "ignore" });
    git("init", "--quiet");
    git("add", "--all");
    git("commit", "--quiet", "--message", "Sample");
    for (const name of ["a", "b"]) {
      const worktree = join(root, fixture, "worktrees", name);
      git("worktree", "add", "--quiet", "-b", name, worktree);
      mkdirSync(join(worktree, "node_modules"));
      symlinkSync(shared, join(worktree, "node_modules", "sample"), "junction");
      symlinkSync(join(folder, "missing"), join(worktree, "node_modules", "broken"));
    }
  }
  expect(remove()).toEqual({ state: "removed" });
  expect(existsSync(root)).toBe(false);
  expect(readFileSync(join(shared, "index.js"), "utf8")).toBe("sample");
});

test.each([
  ["before the lists and the mark", (root: string) => rmSync(join(root, "tmp"), { recursive: true })],
  ["after the mark", (root: string) => readdirSync(root).forEach((name) => rmSync(join(root, name), { recursive: true }))],
  ["after the folder", (root: string) => rmSync(root, { recursive: true })],
])("a deletion that was interrupted %s goes on", (_, interrupt) => {
  const { root, remove } = abandoned();
  mkdirSync(join(root, "tmp"));
  interrupt(root);
  expect(remove()).toEqual({ state: "removed" });
  expect(existsSync(root)).toBe(false);
  expect(remove()).toEqual({ state: "removed" });
});

test("a folder that took the place of the one of the run stays, and so does what a link there leads to", () => {
  const theirs = join(folder, "theirs");
  mkdirSync(theirs);
  writeFileSync(join(theirs, "file.txt"), "theirs");

  const replaced = abandoned();
  renameSync(replaced.root, join(folder, "moved"));
  mkdirSync(replaced.root);
  writeFileSync(join(replaced.root, "file.txt"), "theirs");
  expect(replaced.remove()).toMatchObject({ state: "uncertain", note: expect.stringContaining("is not the folder that this run made") });
  expect(readFileSync(join(replaced.root, "file.txt"), "utf8")).toBe("theirs");

  const linked = abandoned();
  rmSync(linked.root, { recursive: true });
  symlinkSync(theirs, linked.root);
  expect(linked.remove().state).toBe("uncertain");
  expect(lstatSync(linked.root).isSymbolicLink()).toBe(true);

  const other = abandoned();
  writeFileSync(join(other.root, ".octave-run"), "another run");
  expect(other.remove()).toMatchObject({ state: "uncertain", note: expect.stringContaining("does not carry the mark") });
  expect(existsSync(other.root)).toBe(true);

  const unmarked = abandoned();
  rmSync(join(unmarked.root, ".octave-run"));
  writeFileSync(join(unmarked.root, "file.txt"), "theirs");
  expect(unmarked.remove().state).toBe("uncertain");
  expect(readFileSync(join(theirs, "file.txt"), "utf8")).toBe("theirs");
});

test("one folder that cannot be told does not keep the others, and the record still has it", () => {
  const { root, record, remove } = abandoned();
  vi.stubEnv(runFolderVariable, root);
  const [own, moved] = [trackedFolder(outside, "own-"), trackedFolder(outside, "moved-")];
  const kept = trackedFolder(outside, "kept-");
  keepEvidence(kept, "sample");
  renameSync(moved, join(folder, "moved"));
  mkdirSync(moved);
  const file = recordFile(records, record.token);
  saveRecord(file, record);
  expect(remove().state).toBe("uncertain");
  expect([own, root, moved, kept].filter(existsSync)).toEqual([moved, kept]);
  expect(record.folders.map(({ path }) => path)).toContain(moved);
  rmSync(moved, { recursive: true });
  expect(remove()).toMatchObject({ state: "kept", note: `${kept} (sample)` });
  rmSync(kept, { recursive: true });
  expect(remove()).toEqual({ state: "removed" });
});

test("where processes cannot be inspected, only a run that is still watched removes its folder", () => {
  const { root, record, remove } = abandoned();
  vi.spyOn(process, "pid", "get").mockReturnValue(-1);
  try {
    expect(remove()).toMatchObject({ state: "uncertain", note: expect.stringContaining("Nobody can tell") });
    expect(existsSync(root)).toBe(true);
    expect(removeRun(record, () => {}, { isWatched: true })).toEqual({ state: "removed" });
  } finally {
    vi.restoreAllMocks();
  }
});

test("a damaged record is reported and removes nothing", () => {
  mkdirSync(records);
  writeFileSync(join(records, "damaged.json"), "{");
  expect(recoverRuns(records).join()).toContain("could not be used");
  expect(existsSync(join(records, "damaged.json"))).toBe(true);
});
