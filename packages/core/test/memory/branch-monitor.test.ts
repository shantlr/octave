import { mkdtempSync, realpathSync, renameSync, rmSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BranchMonitor, fallbackPause, type WatchFolder } from "../../src/memory/lifecycle/branch-monitor.ts";
import { createRepository, git } from "../support/repository.ts";

let folder: string;
let monitor: BranchMonitor | undefined;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-branches-")));
});
afterEach(() => {
  monitor?.close();
  monitor = undefined;
  vi.useRealTimers();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** The watchers of the system, in the hands of the test. */
function fakeWatchers() {
  const open = new Set<{ folder: string; tell: (name: string | null) => void; fail: () => void }>();
  const broken = new Set<string>();
  const watch: WatchFolder = (place, _, changed, failed) => {
    if (broken.has(place)) throw new Error("No more watchers");
    const watcher = { folder: place, tell: changed, fail: failed };
    open.add(watcher);
    return { close: () => void open.delete(watcher) };
  };
  const at = (place: string) => [...open].find((watcher) => watcher.folder === place)!;
  return { open, broken, watch, at };
}

function monitorOf(paths: () => string[], watchFolder?: WatchFolder) {
  const looks: (string[] | "all")[] = [];
  monitor = new BranchMonitor({ paths, changed: (found) => looks.push(found ? [...found].sort() : "all"), watchFolder });
  return { monitor, looks };
}

const withClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
const shop = () => createRepository(join(folder, "shop"), { "price.txt": "1\n" });

test("worktrees of a repository share one watch, and a burst is one look at that repository only", async () => {
  const root = shop();
  const second = join(folder, "second");
  git(root, "worktree", "add", "--quiet", "-b", "second", second);
  const depot = createRepository(join(folder, "depot"), { "box.txt": "1\n" });
  withClock();
  const { open, watch, at } = fakeWatchers();
  const { monitor, looks } = monitorOf(() => [root, second, depot], watch);
  monitor.start();
  await monitor.follow();
  expect([...open].map((watcher) => watcher.folder).sort()).toEqual([join(depot, ".git"), join(depot, ".git/refs/heads"), join(root, ".git"), join(root, ".git/refs/heads")]);
  vi.advanceTimersByTime(1000);
  expect(looks).toEqual(["all"]);
  looks.length = 0;

  const refs = at(join(root, ".git/refs/heads"));
  for (const name of ["main.lock", "main", "second"]) refs.tell(name);
  at(join(root, ".git")).tell("packed-refs");
  vi.advanceTimersByTime(299);
  expect(looks).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(looks).toEqual([[second, root]]);

  // Somebody who never stops moving refs cannot keep the look away.
  looks.length = 0;
  for (let time = 0; time < 6000; time += 200) {
    refs.tell("main");
    vi.advanceTimersByTime(200);
  }
  expect(looks.length).toBeGreaterThanOrEqual(1);
  expect(looks.length).toBeLessThanOrEqual(2);
});

test("files of the checkout, the index and lock files say nothing about branches", async () => {
  const root = shop();
  withClock();
  const { watch, at } = fakeWatchers();
  const { monitor, looks } = monitorOf(() => [root], watch);
  monitor.start();
  await monitor.follow();
  vi.advanceTimersByTime(1000);
  looks.length = 0;
  for (const name of ["index", "index.lock", "HEAD", "objects", "FETCH_HEAD", "packed-refs.lock"]) at(join(root, ".git")).tell(name);
  at(join(root, ".git/refs/heads")).tell("octave/new.lock");
  vi.advanceTimersByTime(5000);
  expect(looks).toEqual([]);
  // The system does not always say what it was.
  at(join(root, ".git")).tell(null);
  vi.advanceTimersByTime(300);
  expect(looks).toEqual([[root]]);
});

test("without any notification, everything is read every 10 minutes and never in between", async () => {
  const root = shop();
  withClock();
  const { open, broken, watch, at } = fakeWatchers();
  broken.add(join(root, ".git/refs/heads"));
  const { monitor, looks } = monitorOf(() => [root], watch);
  monitor.start();
  await monitor.follow();
  expect(open.size).toBe(0);
  vi.advanceTimersByTime(1000);
  expect(looks).toEqual(["all"]);
  vi.advanceTimersByTime(fallbackPause - 1001);
  expect(looks).toHaveLength(1);
  broken.clear();
  vi.advanceTimersByTime(1);
  expect(looks).toEqual(["all", "all"]);
  await monitor.follow();
  expect(open.size).toBe(2);

  // One that fails later goes as a whole, and comes back the same way.
  at(join(root, ".git")).fail();
  expect(open.size).toBe(0);
  vi.advanceTimersByTime(fallbackPause);
  await monitor.follow();
  expect(open.size).toBe(2);
  expect(looks.filter((look) => look === "all")).toHaveLength(3);
});

test("a repository that was made anew is watched anew, and one that nobody needs is left alone", async () => {
  const root = shop();
  withClock();
  const { open, watch } = fakeWatchers();
  let paths = [root];
  const { monitor } = monitorOf(() => paths, watch);
  await monitor.follow();
  const before = [...open];
  await monitor.follow();
  expect([...open]).toEqual(before);
  renameSync(root, join(folder, "old"));
  shop();
  await monitor.follow();
  expect(open.size).toBe(2);
  expect([...open].some((watcher) => before.includes(watcher))).toBe(false);
  paths = [];
  await monitor.follow();
  expect(open.size).toBe(0);
});

test("the real system tells about commits, branches and packed refs", { timeout: 120_000 }, async ({ skip, onTestFinished }) => {
  const root = shop();
  // A busy Mac can drop events for every program. What the monitor misses then is the work of the fallback check.
  let told = 0;
  const plain = watch(join(root, ".git"), { recursive: true }, (_, name) => {
    if (!name || /^(?:refs\/heads\/.*(?<!\.lock)|packed-refs)$/.test(name)) told += 1;
  });
  onTestFinished(() => plain.close());
  const { monitor, looks } = monitorOf(() => [root]);
  await monitor.follow();
  await vi.waitFor(() => expect(looks).toEqual([[root]]), { timeout: 5000 });
  const quiet = async () => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    looks.length = 0;
  };
  await quiet();
  for (const change of [["commit", "--quiet", "--allow-empty", "--message", "Change"], ["branch", "octave/nested"], ["pack-refs", "--all"], ["branch", "--delete", "octave/nested"]]) {
    told = 0;
    git(root, ...change);
    // A busy Mac tells late.
    await vi.waitFor(() => expect(looks.length).toBeGreaterThan(0), { timeout: 20_000 }).catch((error: unknown) => {
      if (told) throw error;
      skip("macOS told nothing about the changed branch, not even to a plain watcher");
    });
    expect(new Set(looks.flat())).toEqual(new Set([root]));
    await quiet();
  }
});
