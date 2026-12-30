import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { CleanupWait } from "@octave/contracts";
import { Store } from "../../src/store.ts";
import { git } from "../support/repository.ts";
import { commit, eventually, head, launch, projectId, type Octave } from "./fixture.ts";
import { cleaned, close, folder, merge, open, prepared } from "./setup.ts";

const day = 86_400_000;

afterEach(() => void vi.useRealTimers());

/** Only the clock of Octave moves. Git, timers and other programs go on as always. */
async function later<Result>(days: number, work: () => Promise<Result>) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + days * day });
  try {
    return await work();
  } finally {
    vi.useRealTimers();
  }
}
const readyAfter = (octave: Octave, days: number) => later(days, async () => (await octave.core.storage()).dropped);
const deletedAfter = (octave: Octave, days: number) => later(days, async () => (await octave.core.cleanUpStorage()).deletedDropped);
const hasBranch = (root: string, name: string) => git(root, "for-each-ref", `refs/heads/${name}`) !== "";
const accepted = { status: "accepted" };
const drop = (octave: Octave, discussionId: string, isDropped = true) => expect(octave.handle({ type: "implementation.drop", implementationId: octave.found(discussionId).id, isDropped })).toEqual(accepted);
const shut = (octave: Octave, discussionId: string) => expect(octave.handle({ type: "discussion.close", discussionId })).toEqual(accepted);
const reopen = (octave: Octave, discussionId: string) => expect(octave.handle({ type: "discussion.reopen", discussionId })).toEqual(accepted);
const wait = (octave: Octave, time: CleanupWait) => octave.handle({ type: "cleanup.save", kind: "branches", wait: time });
const include = (octave: Octave, isIncluded: boolean) => expect(octave.handle({ type: "cleanup.include-dropped", isIncluded })).toEqual(accepted);

/** With a commit that is nowhere else, and with edits. */
async function dropped() {
  const work = await prepared();
  writeFileSync(join(work.checkout, "price.txt"), "12\n");
  writeFileSync(join(work.checkout, "notes.txt"), "new\n");
  drop(work.octave, work.discussionId);
  return {
    ...work,
    expectKept: () => expect([existsSync(work.checkout), hasBranch(work.root, work.branch)]).toEqual([true, true]),
    expectGone: () => expect([existsSync(work.checkout), hasBranch(work.root, work.branch)]).toEqual([false, false]),
  };
}

test("it goes seven days after its discussion was closed, with everything in it, and no copy stays", async () => {
  const { octave, root, start, repositoryId, discussionId, branch, expectKept, expectGone } = await dropped();
  const active = await launch(octave, repositoryId);
  git(root, "branch", "octave/from-a-colleague");
  // Dropped for a long time, and still open.
  expect(await readyAfter(octave, 1000)).toBe(0);
  expect(await deletedAfter(octave, 1000)).toBe(0);
  expectKept();

  shut(octave, discussionId);
  expect(await readyAfter(octave, 6.9)).toBe(0);
  expect(await deletedAfter(octave, 6.9)).toBe(0);
  expectKept();
  expect(await readyAfter(octave, 7.1)).toBe(1);
  expect(await deletedAfter(octave, 7.1)).toBe(1);
  expectGone();
  expect(await readyAfter(octave, 7.1)).toBe(0);
  expect(existsSync(active.checkout) && hasBranch(root, active.branch) && hasBranch(root, "octave/from-a-colleague")).toBe(true);
  expect(head(root)).toBe(start);
  // Octave keeps the state of each turn in refs of its own. Only the one of the other implementation is there.
  expect(git(root, "for-each-ref", "--format=%(refname)", "refs/octave").split("\n").filter(Boolean)).toHaveLength(2);

  // The discussion is still there, and says what happened, also after a new start.
  for (const isRestarted of [false, true]) {
    if (isRestarted) await close(octave);
    const now = isRestarted ? open() : octave;
    reopen(now, discussionId);
    drop(now, discussionId, false);
    expect(now.found(discussionId)).toMatchObject({ branch, issue: { code: "discarded" } });
    expect(await now.core.resolveImplementationWorkspace(discussionId)).toMatchObject({ status: "unavailable", code: "discarded" });
    expect(now.handle({ type: "implementation.decide", implementationId: now.found(discussionId).id, choice: "recreate" })).toEqual({ status: "rejected", reason: "not-applicable" });
  }
});

test("opening the discussion or taking the work up again keeps it, and the wait starts again with the next closing", async () => {
  const { octave, discussionId, expectKept, expectGone } = await dropped();
  shut(octave, discussionId);
  reopen(octave, discussionId);
  expect(await deletedAfter(octave, 100)).toBe(0);
  drop(octave, discussionId, false);
  shut(octave, discussionId);
  expect(await deletedAfter(octave, 100)).toBe(0);
  expectKept();
  reopen(octave, discussionId);
  drop(octave, discussionId);
  await later(6, async () => shut(octave, discussionId));
  expect(await deletedAfter(octave, 12)).toBe(0);
  expectKept();
  expect(await deletedAfter(octave, 13.1)).toBe(1);
  expectGone();
});

test("whoever comes back while the cleanup is at work keeps what is not gone yet", async () => {
  const { octave, root, discussionId, branch, checkout, source, expectKept } = await dropped();
  shut(octave, discussionId);
  const early = deletedAfter(octave, 8);
  reopen(octave, discussionId);
  expect(await early).toBe(0);
  expectKept();

  // Between the worktree and the branch.
  shut(octave, discussionId);
  const late = deletedAfter(octave, 8);
  await eventually(() => !existsSync(checkout), "the worktree");
  reopen(octave, discussionId);
  drop(octave, discussionId, false);
  expect(await late).toBe(0);
  expect(head(root, branch)).toBe(source);
  expect(await octave.core.resolveImplementationWorkspace(discussionId)).toMatchObject({ code: "removed" });
  octave.handle({ type: "implementation.decide", implementationId: octave.found(discussionId).id, choice: "recreate" });
  await eventually(() => existsSync(checkout) && octave.found(discussionId).issue === null, "the worktree to come back");
  expect(head(checkout)).toBe(source);
});

test("the switch is on at first, keeps its place through a restart and through Never, and leaves merged branches alone", async () => {
  const { octave, root, repositoryId, discussionId, expectKept, expectGone } = await dropped();
  const merged = await launch(octave, repositoryId);
  commit(merged.checkout, { "other.txt": "1\n" });
  expect(await merge(octave, merged.discussionId, { removesCheckout: true })).toMatchObject({ status: "merged" });
  await cleaned(octave, merged.discussionId);
  shut(octave, discussionId);
  expect(octave.workspace().cleansDropped).toBe(true);
  include(octave, false);
  await close(octave);

  const again = open();
  expect(again.workspace().cleansDropped).toBe(false);
  expect(await readyAfter(again, 100)).toBe(0);
  expect(await later(100, () => again.core.cleanUpStorage())).toMatchObject({ deletedBranches: 1, deletedDropped: 0 });
  expect(hasBranch(root, merged.branch)).toBe(false);
  expectKept();
  wait(again, "never");
  expect(again.workspace().cleansDropped).toBe(false);
  include(again, true);
  expect(await deletedAfter(again, 1000)).toBe(0);
  expectKept();
  wait(again, "30d");
  expect(again.workspace().cleansDropped).toBe(true);
  expect(await deletedAfter(again, 29)).toBe(0);
  expect(await deletedAfter(again, 31)).toBe(1);
  expectGone();
});

test("a project can have its own time", async () => {
  const { octave, discussionId, expectKept, expectGone } = await dropped();
  shut(octave, discussionId);
  const { id, name, color, agentOverride } = octave.workspace().projects.find((project) => project.id === projectId)!;
  const override = (branches: CleanupWait) => octave.handle({ type: "project.update", projectId: id, name, color, agentOverride, cleanup: { branches } });
  override("never");
  expect(await deletedAfter(octave, 1000)).toBe(0);
  expectKept();
  wait(octave, "never");
  override("24h");
  expect(await deletedAfter(octave, 0.9)).toBe(0);
  expect(await deletedAfter(octave, 1.1)).toBe(1);
  expectGone();
});

test("a branch that other work needs stays until that is over", async () => {
  const { octave, root, repositoryId, discussionId, branch, checkout } = await dropped();
  const next = await launch(octave, repositoryId, { baseRef: `refs/heads/${branch}`, targetRef: "refs/heads/main" });
  shut(octave, discussionId);
  expect(await deletedAfter(octave, 8)).toBe(0);
  expect([existsSync(checkout), hasBranch(root, branch)]).toEqual([false, true]);
  // Nothing could be done about it now.
  expect(await readyAfter(octave, 8)).toBe(0);
  drop(octave, next.discussionId);
  shut(octave, next.discussionId);
  expect(await deletedAfter(octave, 8)).toBe(2);
  expect(hasBranch(root, branch) || hasBranch(root, next.branch)).toBe(false);
});

test("a branch that a plan shares stays", async () => {
  const { octave, root, repositoryId, discussionId, branch } = await dropped();
  shut(octave, discussionId);
  await close(octave);
  const store = new Store(join(folder, "octave.db"));
  store.features.add({ id: discussionId, repositoryId, ref: `refs/heads/${branch}` }, true);
  store.close();
  const again = open();
  expect(await deletedAfter(again, 100)).toBe(0);
  expect(hasBranch(root, branch)).toBe(true);
});

test("one that cannot go now does not hold up the others, and is tried again", async () => {
  const { octave, root, repositoryId, discussionId, checkout, expectKept, expectGone } = await dropped();
  const other = await launch(octave, repositoryId);
  drop(octave, other.discussionId);
  for (const id of [discussionId, other.discussionId]) shut(octave, id);
  git(root, "worktree", "lock", checkout);
  expect(await deletedAfter(octave, 8)).toBe(1);
  expect(existsSync(other.checkout)).toBe(false);
  expectKept();
  expect(await readyAfter(octave, 8)).toBe(1);
  git(root, "worktree", "unlock", checkout);
  expect(await deletedAfter(octave, 8)).toBe(1);
  expectGone();
});

test("merged work that was dropped later belongs to the cleanup of merged branches", async () => {
  const { octave, discussionId, checkout, root, branch } = await prepared();
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
  drop(octave, discussionId);
  shut(octave, discussionId);
  expect(await deletedAfter(octave, 100)).toBe(0);
  expect(existsSync(checkout) && hasBranch(root, branch)).toBe(true);
});
