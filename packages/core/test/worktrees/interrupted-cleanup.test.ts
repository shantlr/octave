import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { git, runWorker } from "./fixture.ts";
import { adminFolder, asideFolder, binding, fixture, removingRoot, worktrees, write, reopen } from "./cleanup-setup.ts";

test("a cleanup that was killed before Git ran keeps the checkout", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "cleanup", killAt: "removal-recorded" });
  expect(await worktrees.inspect(request)).toMatchObject({ state: "unfinished", issue: { code: "cleanup-unfinished" } });
  await expect(worktrees.prepare(request)).rejects.toMatchObject({ code: "cleanup-unfinished" });
  expect((await worktrees.recover(request)).state).toBe("ready");
  expect(readFileSync(join(binding.path, "price.txt"), "utf8")).toBe("10\n");
});

test("a cleanup that was killed after Git ran is finished", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "cleanup", killAt: "checkout-removed" });
  expect((await worktrees.recover(request)).state).toBe("removed");
});

test("a checkout that was not set aside yet keeps edits made after the crash", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "cleanup", killAt: "removal-recorded" });
  write("price.txt", "later\n");
  expect((await worktrees.recover(request)).state).toBe("ready");
  expect(readFileSync(join(binding.path, "price.txt"), "utf8")).toBe("later\n");
});

test("a half-deleted checkout is finished, and never comes back as ready", async () => {
  const { root, request, repository } = fixture;
  for (const isLinkGone of [true, false]) {
    await runWorker({ root, request, action: "cleanup", killAt: "checkout-set-aside" });
    expect(existsSync(binding.path)).toBe(false);
    rmSync(join(asideFolder(), "price.txt"));
    if (isLinkGone) rmSync(join(asideFolder(), ".git"));
    expect((await worktrees.recover(request)).state).toBe("removed");
    expect(git(repository, "worktree", "list").split("\n")).toHaveLength(1);
    expect((await worktrees.recover(request, "recreate")).state).toBe("ready");
  }
});

test("Git was stopped between moving the folder and noting it", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "cleanup", killAt: "checkout-set-aside" });
  writeFileSync(join(adminFolder(), "gitdir"), `${join(binding.path, ".git")}\n`);
  expect((await worktrees.recover(request)).state).toBe("removed");
});

test.each(["octave-token", "gitdir", "HEAD"])("Git was stopped while it deleted its own folder, after %s", async (name) => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "cleanup", killAt: "checkout-set-aside" });
  rmSync(asideFolder(), { recursive: true });
  rmSync(join(adminFolder(), name));
  expect((await worktrees.recover(request)).state).toBe("removed");
  expect(existsSync(adminFolder())).toBe(false);
  expect((await worktrees.recover(request, "recreate")).state).toBe("ready");
});

test.each([
  ["move", "removal-recorded"],
  ["remove", "checkout-set-aside"],
] as const)("recovery waits for git worktree %s after the worker dies", async (pauseGit, killAt) => {
  const { root, request } = fixture;
  const result = join(root, "result");
  const worker = await runWorker({ root, request, action: "cleanup", killAt, pauseGit });
  worktrees.close();
  reopen({ lockTimeoutMs: 0 });
  try {
    expect(worker.signal).toBe("SIGKILL");
    expect(await worktrees.recover(request)).toMatchObject({ state: "blocked", issue: { code: "busy" } });
    expect(existsSync(result)).toBe(false);
  } finally {
    writeFileSync(join(root, "release"), "");
  }
  await vi.waitFor(() => expect(readFileSync(result, "utf8").trim()).toBe("0"), { timeout: 5000 });
  worktrees.close();
  reopen({});
  expect((await worktrees.recover(request)).state).toBe("removed");
  expect((await worktrees.recover(request, "recreate")).state).toBe("ready");
  write("work.txt");
  expect((await worktrees.inspect(request)).state).toBe("ready");
  expect(readFileSync(join(binding.path, "work.txt"), "utf8")).toBe("text\n");
});

test("a file that appears at the last moment brings the checkout back", async () => {
  const { request, repository } = fixture;
  git(repository, "config", "status.showUntrackedFiles", "no");
  worktrees.close();
  reopen({ afterStep: (step) => { if (step === "checkout-set-aside") writeFileSync(join(asideFolder(), "late.txt"), "late"); } });
  await expect(worktrees.cleanup(request)).rejects.toMatchObject({ code: "git-failed" });
  expect(readFileSync(join(binding.path, "late.txt"), "utf8")).toBe("late");
  expect((await worktrees.inspect(request)).state).toBe("ready");
});

test("a file that appears in a folder set aside before a crash is kept", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "cleanup", killAt: "checkout-set-aside" });
  const late = join(asideFolder(), "late.txt");
  writeFileSync(late, "late");
  expect((await worktrees.recover(request)).issue?.code).toBe("cleanup-leftover");
  expect(readFileSync(late, "utf8")).toBe("late");
  rmSync(asideFolder(), { recursive: true });
  expect((await worktrees.recover(request)).state).toBe("removed");
});

test("an occupied staging destination keeps both folders until recovery", async () => {
  const { request } = fixture;
  const destination = join(removingRoot(), readFileSync(join(adminFolder(), "octave-token"), "utf8").trim());
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  await expect(worktrees.cleanup(request)).rejects.toMatchObject({ code: "directory-occupied" });
  expect((await worktrees.recoverOne(request)).state).toBe("blocked");
  expect(readFileSync(join(binding.path, "price.txt"), "utf8")).toBe("10\n");
  rmSync(destination, { recursive: true });
  expect((await worktrees.recoverOne(request)).state).toBe("ready");
});

test("a staging root that cannot be created leaves the checkout ready", async () => {
  writeFileSync(removingRoot(), "occupied");
  await expect(worktrees.cleanup(fixture.request)).rejects.toThrow();
  expect(readFileSync(removingRoot(), "utf8")).toBe("occupied");
  rmSync(removingRoot());
  expect((await worktrees.recoverOne(fixture.request)).state).toBe("ready");
});

test.each(["cleanup", "discard"])("%s leaves a replaced staging directory alone", async (operation) => {
  const { request } = fixture;
  worktrees.close();
  reopen({ afterStep(step) {
    if (step !== "checkout-set-aside") return;
    const aside = asideFolder();
    renameSync(aside, join(fixture.folder, "saved"));
    mkdirSync(aside);
    writeFileSync(join(aside, "notes"), "keep");
  } });
  const result = operation === "cleanup" ? worktrees.cleanup(request) : worktrees.discard(request, { mayRemove: () => true, mayDeleteBranch: () => true });
  await expect(result).rejects.toMatchObject({ code: "cleanup-leftover" });
  expect((await worktrees.recoverOne(request)).state).toBe("blocked");
  expect(readFileSync(join(asideFolder(), "notes"), "utf8")).toBe("keep");
});
