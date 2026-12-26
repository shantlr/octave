import { expect, test, vi } from "vitest";
import { OwnedProcesses } from "../src/implementations/owned-processes.ts";

// The list of processes cannot be read, as on a computer that is far too busy.
vi.mock("node:child_process", () => ({ execFile: (_file: string, _args: string[], _options: object, done: (error: Error) => void) => void setTimeout(() => done(new Error("timeout")), 1) }));

test("when nobody can tell what still runs, something could", async () => {
  const owned = new OwnedProcesses(1);
  expect(await owned.alive()).toBeUndefined();
  expect(await owned.settle(0)).toBe(1);
  owned.stopLooking();
});
