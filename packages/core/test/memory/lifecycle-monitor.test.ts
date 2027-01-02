import { renameSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { fallbackPause, type WatchFolder } from "../../src/memory/lifecycle/branch-monitor.ts";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { git } from "../support/repository.ts";
import { createShop, folder, kinds, merge, start, stop, until, worked } from "./lifecycle-setup.ts";

afterEach(() => vi.useRealTimers());

const deaf: WatchFolder = () => ({ close() {} });
/** Tells what the system would, because a busy Mac drops some of it. `branch-monitor.test.ts` listens to the real one. */
function toldByHand() {
  const told = new Set<(name: string | null) => void>();
  const watch: WatchFolder = (place, _, changed) => {
    if (!place.endsWith(join("refs", "heads"))) return { close() {} };
    told.add(changed);
    return { close: () => void told.delete(changed) };
  };
  return { watch, tell: (branch: string) => told.forEach((changed) => changed(branch)) };
}
const failures = (records: string[]) => records.filter((record) => record.startsWith("lifecycle.look-failed")).length;

test("a merge outside of Octave is found as soon as the branch moves", { timeout: 60_000 }, async () => {
  const { watch, tell } = toldByHand();
  const octave = start({ watchBranches: watch });
  const root = createShop();
  const work = await worked(octave, root);
  // One look covers the time until the system tells about a new folder.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await octave.core.settle(3000);
  merge(root, work.branch);
  expect(kinds(work.id)).not.toContain("merged");
  tell("main");
  await until(() => expect(kinds(work.id)).toContain("merged"));
  git(root, "reset", "--quiet", "--hard", `${work.tip}~1`);
  tell("main");
  await until(() => expect(kinds(work.id)).toContain("lost"));
});

test("the 10-minute check finds what no notification told, and retries a failed read although no branch moved", { timeout: 30_000 }, async () => {
  const octave = start({ watchBranches: deaf });
  const root = createShop();
  const work = await worked(octave, root);
  await stop(octave.core);

  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const again = start({ watchBranches: deaf });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await again.core.settle(3000);
  merge(root, work.branch);
  const moved = join(folder, "away");
  renameSync(root, moved);
  const before = failures(again.records);
  vi.advanceTimersByTime(fallbackPause);
  await vi.waitFor(() => expect(failures(again.records)).toBeGreaterThan(before), { timeout: 5000 });
  expect(kinds(work.id)).not.toContain("merged");
  expect(kinds(work.id)).not.toContain("lost");

  renameSync(moved, root);
  vi.advanceTimersByTime(fallbackPause - 1);
  await again.core.settle(3000);
  expect(kinds(work.id)).not.toContain("merged");
  vi.advanceTimersByTime(1);
  await vi.waitFor(() => expect(kinds(work.id)).toContain("merged"), { timeout: 5000 });
});

test("reading the knowledge of a discussion asks only the repositories of its projects", { timeout: 30_000 }, async () => {
  const octave = start({ watchBranches: deaf });
  const root = createShop();
  const work = await worked(octave, root);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  merge(root, work.branch);
  octave.handle({ type: "memory.preview", discussionId: "roses", text: "Prices", agent: sampleSelection });
  await octave.core.settle(3000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(kinds(work.id)).not.toContain("merged");
  octave.handle({ type: "memory.preview", discussionId: "other", text: "Prices", agent: sampleSelection });
  await until(() => expect(kinds(work.id)).toContain("merged"));
});
