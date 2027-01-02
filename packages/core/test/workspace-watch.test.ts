import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkspaceWatch, partsOf, type StudioScan, type WorkspacePart } from "../src/designs/workspace-watch.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-workspace-")));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(folder, { recursive: true, force: true });
});

/** The system, in the hands of the test. */
function setUp() {
  const watchers: (EventEmitter & { tell: (name: string | null) => void; isClosed: boolean })[] = [];
  const system = { isBroken: false };
  const watch = new WorkspaceWatch(((_path: string, _options: object, tell: (event: string, name: string | null) => void) => {
    if (system.isBroken) throw new Error("No more watchers");
    const watcher = Object.assign(new EventEmitter(), { tell: (name: string | null) => tell("change", name), isClosed: false, close: () => void (watcher.isClosed = true) });
    watchers.push(watcher);
    return watcher;
  }) as never);
  const follow = () => {
    const seen: WorkspacePart[][] = [];
    const scans: StudioScan[] = [];
    const leave = watch.follow(folder, (parts, scan) => {
      seen.push([...parts].sort());
      if (parts.has("studio")) scans.push(scan());
    });
    return { seen, scans, leave };
  };
  return { watchers, system, follow };
}

test("names tell which part changed, and an unknown name can be either", () => {
  expect(partsOf("brief/brief.md")).toEqual(["brief"]);
  expect(partsOf("brief")).toEqual(["brief"]);
  expect(partsOf("studio/price/v1/index.html")).toEqual(["studio"]);
  expect(partsOf("studio")).toEqual(["studio"]);
  for (const name of [".tmp/brief-1", "notes.md", "briefs/a.md", "studio-old/index.html"]) expect(partsOf(name)).toEqual([]);
  for (const name of [null, ""]) expect(partsOf(name)).toEqual(["brief", "studio"]);
});

test("a change is looked at in its own part, and mixed or unnamed changes in both", () => {
  const { watchers, follow } = setUp();
  const { seen, leave } = follow();
  const [watcher] = watchers;
  // An early change does not take the place of the first look, which covers what the system did not tell.
  watcher!.tell("brief/brief.md");
  vi.advanceTimersByTime(1000);
  expect(seen).toEqual([["brief"], ["brief", "studio"]]);
  seen.length = 0;
  const change = (...names: (string | null)[]) => {
    for (const name of names) watcher!.tell(name);
    vi.advanceTimersByTime(300);
    return seen.splice(0);
  };
  expect(change("brief/brief.md", "brief/brief.md")).toEqual([["brief"]]);
  expect(change("studio/price/v1/index.html", "studio/price/v1/design.json")).toEqual([["studio"]]);
  expect(change("studio/price/v1/index.html", "brief/brief.md")).toEqual([["brief", "studio"]]);
  expect(change(null)).toEqual([["brief", "studio"]]);
  expect(change(".tmp/brief-1")).toEqual([]);
  watcher!.tell("brief/brief.md");
  leave();
  vi.advanceTimersByTime(10_000);
  expect(seen).toEqual([]);
  expect(watcher!.isClosed).toBe(true);
});

test("a discussion and its thread share one watcher and one scan", () => {
  mkdirSync(join(folder, "studio/price/v1"), { recursive: true });
  writeFileSync(join(folder, "studio/price/v1/index.html"), "<p>Price</p>");
  writeFileSync(join(folder, "studio/price/v1/design.json"), JSON.stringify({ title: "Price" }));
  const { watchers, follow } = setUp();
  const [main, thread] = [follow(), follow()];
  vi.advanceTimersByTime(1000);
  expect(watchers).toHaveLength(1);
  for (const { scans } of [main, thread]) scans.length = 0;
  watchers[0]!.tell("studio/price/v1/index.html");
  vi.advanceTimersByTime(300);
  expect(main.scans[0]!.pages).toMatchObject([{ title: "Price" }]);
  expect(thread.scans[0]).toBe(main.scans[0]);
  main.leave();
  expect(watchers[0]!.isClosed).toBe(false);
  thread.leave();
  expect(watchers[0]!.isClosed).toBe(true);
  follow().leave();
  expect(watchers).toHaveLength(2);
});

test("a watcher that fails is replaced, and both parts are looked at", () => {
  const { watchers, system, follow } = setUp();
  system.isBroken = true;
  const { seen, leave } = follow();
  vi.advanceTimersByTime(1000);
  expect(seen).toEqual([["brief", "studio"]]);
  system.isBroken = false;
  vi.advanceTimersByTime(5000);
  expect(watchers).toHaveLength(1);
  seen.length = 0;
  watchers[0]!.emit("error", new Error("Gone"));
  expect(watchers[0]!.isClosed).toBe(true);
  vi.advanceTimersByTime(5300);
  expect(watchers).toHaveLength(2);
  expect(seen).toEqual([["brief", "studio"]]);
  leave();
  vi.advanceTimersByTime(20_000);
  expect(watchers).toHaveLength(2);
});
