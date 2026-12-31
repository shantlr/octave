import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { JournalWatch } from "../src/journal-watch.ts";

let folder: string;
let watch: JournalWatch;
const long = 20_000;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-journal-watch-"));
  watch = new JournalWatch(join(folder, "run.db"));
});
afterEach(() => {
  watch.close();
  rmSync(folder, { recursive: true, force: true });
});

const time = async (work: () => Promise<void>) => {
  const since = performance.now();
  await work();
  return performance.now() - since;
};

// That a written journal wakes the loop is up to Linux, so `tools/check-runner-connection.ts` tests it there.

test("a change during a look is not missed", async () => {
  watch.wake();
  expect(await time(() => watch.changed(long))).toBeLessThan(long / 4);
});

test("a journal that cannot be watched is looked at often", async () => {
  const blind = new JournalWatch(join(folder, "missing/run.db"));
  expect(await time(() => blind.changed())).toBeLessThan(200);
});
