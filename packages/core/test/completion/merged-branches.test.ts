import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { Cleanup } from "../../src/cleanup/cleanup.ts";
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
const readyAfter = (octave: Octave, days: number) => later(days, async () => (await octave.core.storage()).branches);
const deletedAfter = (octave: Octave, days: number) => later(days, async () => (await octave.core.cleanUpStorage()).deletedBranches);
const hasBranch = (root: string, name: string) => git(root, "for-each-ref", `refs/heads/${name}`) !== "";

async function mergedAndRemoved(more: Parameters<typeof prepared>[0] = {}) {
  const work = await prepared(more);
  expect(await merge(work.octave, work.discussionId, { removesCheckout: true })).toMatchObject({ status: "merged" });
  await cleaned(work.octave, work.discussionId);
  expect(existsSync(work.checkout)).toBe(false);
  return work;
}

test("a merged branch goes after seven days, and its discussion and comparison still open", async () => {
  const { octave, root, branch, discussionId } = await mergedAndRemoved();
  git(root, "update-ref", `refs/remotes/origin/${branch}`, branch);
  git(root, "config", `branch.${branch}.remote`, "origin");
  expect(await readyAfter(octave, 6.9)).toBe(0);
  expect(await deletedAfter(octave, 6.9)).toBe(0);
  expect(hasBranch(root, branch)).toBe(true);

  expect(await readyAfter(octave, 7.1)).toBe(1);
  expect(hasBranch(root, branch)).toBe(true);
  expect(await deletedAfter(octave, 7.1)).toBe(1);
  expect(hasBranch(root, branch)).toBe(false);
  expect(await readyAfter(octave, 7.1)).toBe(0);
  expect(git(root, "for-each-ref", "--format=%(refname)", "refs/remotes").trim()).toBe(`refs/remotes/origin/${branch}`);
  expect(git(root, "config", "--list")).not.toContain(`branch.${branch}`);

  await close(octave);
  const again = open();
  expect(again.workspace().entries.some((entry) => entry.discussionId === discussionId)).toBe(true);
  expect((await again.look(discussionId)).status).toBe("started");
  expect(await again.complete({ type: "completion.files", discussionId })).toMatchObject({ status: "loaded", changes: { files: [{ path: "price.txt" }] } });
  expect(await again.complete({ type: "completion.file", discussionId, path: "price.txt" })).toMatchObject({ status: "loaded" });
  expect(await again.core.resolveImplementationWorkspace(discussionId)).toMatchObject({ code: "removed", message: "The checkout was cleaned up. Its work was merged into main." });
});

test("a foreign branch with such a name stays, and so does one that somebody merged by hand", async () => {
  const { octave, root, repositoryId } = await mergedAndRemoved();
  git(root, "branch", "octave/from-a-colleague");
  const byHand = await launch(octave, repositoryId);
  commit(byHand.checkout, { "other.txt": "1\n" });
  git(root, "merge", "--quiet", "--no-edit", byHand.branch);
  git(root, "worktree", "remove", "--force", byHand.checkout);
  expect(await readyAfter(octave, 100)).toBe(1);
  expect(await deletedAfter(octave, 100)).toBe(1);
  expect(hasBranch(root, "octave/from-a-colleague")).toBe(true);
  expect(hasBranch(root, byHand.branch)).toBe(true);
});

test("unmerged work and a merged branch with its worktree stay, until the person removes the worktree with Git", async () => {
  const { octave, root, repositoryId, branch, checkout, discussionId } = await prepared();
  const unmerged = await launch(octave, repositoryId);
  commit(unmerged.checkout, { "other.txt": "1\n" });
  await merge(octave, discussionId);
  expect(await readyAfter(octave, 100)).toBe(0);
  expect(await deletedAfter(octave, 100)).toBe(0);
  expect(hasBranch(root, branch) && hasBranch(root, unmerged.branch)).toBe(true);

  // A missing folder is not enough. Git still has the worktree then.
  rmSync(checkout, { recursive: true });
  expect(await deletedAfter(octave, 100)).toBe(0);
  git(root, "worktree", "prune");
  expect(await deletedAfter(octave, 100)).toBe(1);
  expect(hasBranch(root, branch)).toBe(false);
  expect(hasBranch(root, unmerged.branch)).toBe(true);
  expect(octave.found(discussionId).completion!.cleanup.state).toBe("removed");
});

test("a branch that moved, is in use or was thrown out of its destination stays", async () => {
  const { octave, root, branch, source, start } = await mergedAndRemoved();
  const expectKept = async () => {
    expect(await readyAfter(octave, 100)).toBe(0);
    expect(await deletedAfter(octave, 100)).toBe(0);
    expect(hasBranch(root, branch)).toBe(true);
  };
  const other = join(folder, "other");
  git(root, "worktree", "add", "--quiet", other, branch);
  await expectKept();
  // In the middle of a rebase, Git names no branch for this worktree.
  git(other, "checkout", "--quiet", "--detach");
  const rebase = join(git(other, "rev-parse", "--absolute-git-dir").trim(), "BISECT_START");
  writeFileSync(rebase, `${branch}\n`);
  await expectKept();
  git(root, "worktree", "remove", "--force", other);

  git(root, "reset", "--quiet", "--hard", start);
  await expectKept();
  git(root, "reset", "--quiet", "--hard", source);
  expect(await readyAfter(octave, 100)).toBe(1);

  // Later than the second of the merge, which is all that Git writes down.
  await new Promise((done) => setTimeout(done, 1100));
  git(root, "update-ref", `refs/heads/${branch}`, start);
  await expectKept();
  // Back at the merged commit, but its history can have work that nothing else knows.
  git(root, "update-ref", `refs/heads/${branch}`, source);
  await expectKept();
});

test("a branch stays while another implementation without a checkout is to start from it", async () => {
  const { octave, root, branch, repositoryId } = await mergedAndRemoved();
  await close(octave);
  const store = new Store(join(folder, "octave.db"));
  const [{ request, discussionId, scope, agent }] = store.implementations.all() as [ReturnType<Store["implementations"]["all"]>[number]];
  store.addDiscussion({ ...store.findDiscussion(discussionId)!, id: "next" });
  store.implementations.add({ id: "next", request: { ...request, launchId: "next" }, discussionId: "next", planningDiscussionId: null, repositoryId, scope, agent, baseRef: `refs/heads/${branch}`, base: head(root, branch), setupCommand: null, targetRef: null });
  store.close();
  const again = open();
  expect(await readyAfter(again, 100)).toBe(0);
  expect(await deletedAfter(again, 100)).toBe(0);
  expect(hasBranch(root, branch)).toBe(true);
});

test("a squashed merge counts, although the commits of the branch are not in the destination", async () => {
  const { octave, root, branch, checkout, discussionId, source, start } = await prepared();
  await close(octave);
  git(root, "merge", "--quiet", "--squash", branch);
  git(root, "commit", "--quiet", "--message", "Squashed");
  const result = head(root);
  const store = new Store(join(folder, "octave.db"));
  store.completions.add({ id: "squashed", implementationId: store.implementations.findByDiscussion(discussionId)!.id, kind: "merge", sourceRef: `refs/heads/${branch}`, source, targetRef: "refs/heads/main", target: start, result, tree: git(root, "rev-parse", `${result}^{tree}`).trim() }, "pending");
  store.completions.update("squashed", { status: "merged", mergedAt: new Date().toISOString() });
  store.close();
  expect(() => git(root, "merge-base", "--is-ancestor", source, "main")).toThrow();

  const again = open();
  await cleaned(again, discussionId);
  expect(existsSync(checkout)).toBe(false);
  expect(await readyAfter(again, 8)).toBe(1);
  expect(await deletedAfter(again, 8)).toBe(1);
  expect(hasBranch(root, branch)).toBe(false);

  // Nothing else has its commits, so Git can have thrown them away before the person asks for them.
  expect(await again.complete({ type: "completion.restore", discussionId })).toEqual({ status: "accepted" });
  expect(head(checkout)).toBe(source);
  await again.complete({ type: "completion.clean-up", discussionId });
  await cleaned(again, discussionId);
  expect(await deletedAfter(again, 8)).toBe(1);
  // Octave keeps the state of each turn in refs of its own.
  for (const ref of git(root, "for-each-ref", "--format=%(refname)", "refs/octave").split("\n").filter(Boolean)) git(root, "update-ref", "-d", ref);
  git(root, "reflog", "expire", "--expire=all", "--expire-unreachable=all", "--all");
  git(root, "gc", "--quiet", "--prune=now");
  expect(await again.complete({ type: "completion.restore", discussionId })).toEqual({
    status: "rejected",
    reason: "failed",
    message: `The branch ${branch} was deleted, and its last commit ${source.slice(0, 7)} is no longer in the repository. The checkout cannot be made again.`,
  });
  expect(again.found(discussionId).completion!.cleanup.state).toBe("removed");
});

test("“Make it again” brings back the branch at the merged commit, also after the destination went on", async () => {
  const { octave, root, branch, checkout, discussionId, source } = await mergedAndRemoved();
  expect(await deletedAfter(octave, 8)).toBe(1);
  commit(root, { "later.txt": "1\n" });
  expect(await octave.complete({ type: "completion.restore", discussionId })).toEqual({ status: "accepted" });
  expect(head(root, branch)).toBe(source);
  expect(head(checkout)).toBe(source);
  expect(git(checkout, "symbolic-ref", "HEAD").trim()).toBe(`refs/heads/${branch}`);
  expect(octave.found(discussionId).completion!.cleanup).toEqual({ state: "kept", issue: null });
  expect(await octave.complete({ type: "completion.restore", discussionId })).toEqual({ status: "rejected", reason: "not-applicable" });
  expect(await deletedAfter(octave, 100)).toBe(0);

  await octave.complete({ type: "completion.clean-up", discussionId });
  await cleaned(octave, discussionId);
  expect(await deletedAfter(octave, 100)).toBe(1);
});

test("the times are kept apart, survive a restart, and a project can have its own", async () => {
  const { octave, root, branch } = await mergedAndRemoved();
  const { id, name, color, agentOverride } = octave.workspace().projects.find((project) => project.id === projectId)!;
  const override = (target: Octave, cleanup: { branches?: "24h" | "never" }) => expect(target.handle({ type: "project.update", projectId: id, name, color, agentOverride, cleanup })).toEqual({ status: "accepted" });
  expect(octave.workspace().cleanupTiming).toEqual({ discussions: "24h", branches: "7d" });
  octave.handle({ type: "cleanup.save", kind: "branches", wait: "never" });
  expect(octave.workspace().cleanupTiming).toEqual({ discussions: "24h", branches: "never" });
  expect(await readyAfter(octave, 1000)).toBe(0);
  expect(await deletedAfter(octave, 1000)).toBe(0);
  override(octave, { branches: "24h" });
  await close(octave);

  const again = open();
  expect(again.workspace().cleanupTiming).toEqual({ discussions: "24h", branches: "never" });
  expect(again.workspace().projects.find((project) => project.id === projectId)!.cleanup).toEqual({ branches: "24h" });
  expect(await readyAfter(again, 2)).toBe(1);
  // Saving something else about the project keeps its choice.
  again.handle({ type: "project.update", projectId: id, name: "Renamed", color, agentOverride });
  expect(await readyAfter(again, 2)).toBe(1);
  override(again, { branches: "never" });
  again.handle({ type: "cleanup.save", kind: "branches", wait: "24h" });
  expect(await readyAfter(again, 1000)).toBe(0);
  override(again, {});
  expect(await readyAfter(again, 2)).toBe(1);
  again.handle({ type: "cleanup.save", kind: "branches", wait: "30d" });
  expect(await readyAfter(again, 29)).toBe(0);
  expect(await deletedAfter(again, 31)).toBe(1);
  expect(hasBranch(root, branch)).toBe(false);
});

test("nothing is deleted while an agent works", async () => {
  const { octave, root, branch, repositoryId } = await mergedAndRemoved();
  octave.agent.waits = true;
  const look = await octave.core.readImplementation({ type: "implementation.look", repositoryId });
  if (look.status !== "found") throw new Error(look.reason);
  const { ref, commit: base } = look.base.branches.find((item) => item.name === "main")!;
  const request = octave.found(octave.workspace().implementations[0]!.discussionId);
  octave.handle({ type: "implementation.launch", launchId: "busy", source: { type: "goal", goal: "More", discussionId: null }, repositoryId, baseRef: ref, base, targetRef: ref, selection: request.agent, setupCommand: null });
  await eventually(() => octave.agent.open.length > 0, "the agent");
  expect(await deletedAfter(octave, 100)).toBe(0);
  expect(hasBranch(root, branch)).toBe(true);
  octave.agent.open[0]!();
  await eventually(() => octave.workspace().runs.every(({ status }) => status !== "streaming"), "the end of the agent");
  expect(await deletedAfter(octave, 100)).toBe(1);
});

test("the background asks shortly after the start and every six hours, and only while no agent works", async () => {
  vi.useFakeTimers();
  let isIdle = true;
  const archives = { run: vi.fn(async () => {}), close: vi.fn() };
  const branches = { clean: vi.fn(async () => 0) };
  const dropped = { clean: vi.fn(async () => 0) };
  const cleanup = new Cleanup({ archives: archives as never, branches: branches as never, dropped: dropped as never, isIdle: () => isIdle, failed: () => {} });
  expect(vi.getTimerCount()).toBe(0);
  cleanup.start();
  await vi.advanceTimersByTimeAsync(30_000);
  expect([archives.run, branches.clean, dropped.clean].map(({ mock }) => mock.calls.length)).toEqual([1, 1, 1]);
  await vi.advanceTimersByTimeAsync(6 * 3_600_000);
  expect(branches.clean).toHaveBeenCalledTimes(2);
  isIdle = false;
  await vi.advanceTimersByTimeAsync(6 * 3_600_000);
  expect(branches.clean).toHaveBeenCalledTimes(2);
  cleanup.close();
  isIdle = true;
  await vi.advanceTimersByTimeAsync(24 * 3_600_000);
  expect(branches.clean).toHaveBeenCalledTimes(2);
});
