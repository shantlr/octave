import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { OwnedProcesses } from "../src/implementations/owned-processes.ts";

vi.mock("node:child_process", () => ({
  execFile: Object.assign((...args: Parameters<typeof list>) => list(...args), {
    [promisify.custom]: async () => ({ stdout: "" }),
  }),
}));
vi.mock("node:timers/promises", () => ({ setTimeout: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)) }));

const start = "Mon Jan  2 12:00:00 2023";
const self = `${process.pid} 1 1 S ${start}\n`;
const root = `84100001 1 84100001 S ${start}\n`;
let output = self + root;
let delay = 4500;
let live = 0;
let peak = 0;
const starts: number[] = [];
const kill = vi.fn();
const unref = vi.fn();

function list(_file: string, args: string[], _options: object, done: (error: Error | null, stdout: string) => void) {
  starts.push(Date.now());
  peak = Math.max(peak, ++live);
  const child = Object.assign(new EventEmitter(), { kill, unref, stdout: { unref }, stderr: { unref }, stdin: { unref } });
  const result = args.join().includes("etime") ? output.replaceAll("\n", " 01:02 2.5 100 node\n") : output;
  setTimeout(() => {
    live--;
    done(result ? null : new Error("failed"), result);
    child.emit("close");
  }, delay);
  return child;
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  starts.length = live = peak = 0;
  output = self + root;
  delay = 4500;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test("six runners skip ticks during a 4.5 second scan", async () => {
  const runners = Array.from({ length: 6 }, () => new OwnedProcesses(84100001, 1000));
  await vi.advanceTimersByTimeAsync(5499);
  expect(peak).toBe(6);
  expect(starts).toHaveLength(6);
  await vi.advanceTimersByTimeAsync(1);
  expect(starts).toHaveLength(12);
  for (const runner of runners) runner.stopLooking();
  await vi.advanceTimersByTimeAsync(10000);
  expect(starts).toHaveLength(12);
  expect(vi.getTimerCount()).toBe(0);
});

test("details and shutdown wait for the background scan and share the detailed list", async () => {
  delay = 1200;
  const owned = new OwnedProcesses(84100001, 1000);
  expect(unref).toHaveBeenCalledTimes(4);
  const details = owned.details();
  const stopped = owned.settle(4000);
  await vi.advanceTimersByTimeAsync(1200);
  output = self;
  await vi.advanceTimersByTimeAsync(2500);
  expect(await details).toMatchObject([{ pid: 84100001, seconds: 62, cpu: 2.5, rssKiB: 100, name: "node" }]);
  expect(await stopped).toBe(0);
  expect(starts).toEqual([0, 1200, 2500]);
  expect(peak).toBe(1);
  owned.stopLooking();
});

test("timeout releases callers but no new scan starts until close", async () => {
  delay = 15000;
  const owned = new OwnedProcesses(84100001, 1000);
  const details = owned.details();
  const signal = vi.spyOn(process, "kill").mockReturnValue(true);
  const ended = owned.end();
  await vi.advanceTimersByTimeAsync(9000);
  await ended;
  expect(await details).toBeNull();
  expect(await owned.settle(0)).toBe(1);
  expect(kill).toHaveBeenCalledWith("SIGKILL");
  expect(signal).not.toHaveBeenCalled();
  delay = 10;
  await vi.advanceTimersByTimeAsync(7999);
  expect(starts).toEqual([0]);
  await vi.advanceTimersByTimeAsync(1021);
  expect(starts).toEqual([0, 17000, 18010]);
  expect(peak).toBe(1);
  owned.stopLooking();
});

test("failure delays double up to 30 seconds and stopping cancels a retry", async () => {
  output = "";
  delay = 1;
  const owned = new OwnedProcesses(84100001, 1000);
  await vi.advanceTimersByTimeAsync(91000);
  expect(starts).toEqual([0, 2001, 6002, 14003, 30004, 60005, 90006]);
  owned.stopLooking();
  expect(vi.getTimerCount()).toBe(0);
});

test("incomplete lists preserve detached children and never authorize signals", async () => {
  delay = 10;
  const signal = vi.spyOn(process, "kill").mockReturnValue(true);
  output += `84100002 84100001 84100002 S ${start}\n`;
  const owned = new OwnedProcesses(84100001);
  owned.stopLooking();
  await vi.advanceTimersByTimeAsync(10);
  output = self + root + "partial row\n";
  const alive = owned.alive();
  const unknown = owned.settle(0);
  await vi.advanceTimersByTimeAsync(10);
  expect(await alive).toBeUndefined();
  expect(await unknown).toBe(1);
  const ending = owned.end();
  await vi.advanceTimersByTimeAsync(20);
  expect(signal).not.toHaveBeenCalled();
  output = self + root.replace("2023", "2024") + `84100002 1 84100002 S ${start}\n84100003 84100001 84100001 S ${start}\n84100004 1 84100004 S ${start}\n`;
  await vi.advanceTimersByTimeAsync(2200);
  expect(signal.mock.calls).toEqual([[84100002, "SIGKILL"]]);
  output = self;
  await vi.advanceTimersByTimeAsync(200);
  await ending;
  expect(vi.getTimerCount()).toBe(0);
});

test("cleanup rechecks a pending observation before signaling a reused PID", async () => {
  delay = 10;
  const signal = vi.spyOn(process, "kill").mockReturnValue(true);
  const owned = new OwnedProcesses(84100001);
  const ending = owned.end();
  output = self + root.replace("2023", "2024");
  await vi.advanceTimersByTimeAsync(30);
  await ending;
  expect(signal).not.toHaveBeenCalled();
  owned.stopLooking();
});

test("a shutdown deadline includes time waiting for the background scan", async () => {
  const owned = new OwnedProcesses(84100001);
  const stopped = owned.settle(500);
  owned.stopLooking();
  await vi.advanceTimersByTimeAsync(500);
  expect(await stopped).toBe(1);
  await vi.advanceTimersByTimeAsync(10000);
  expect(starts).toEqual([0]);
  expect(vi.getTimerCount()).toBe(0);
});
