import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { git, runWorker } from "./fixture.ts";
import { adminFolder, asideFolder, binding, fixture, worktrees, write, reopen } from "./cleanup-setup.ts";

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

test.each([0, 15, 30, 45, 60, 90])("Git that outlives a killed cleanup by %i ms cannot reach new work", async (killAfterMs) => {
  const { root, request } = fixture;
  mkdirSync(join(binding.path, "ignored"));
  for (let index = 0; index < 5000; index++) write(`ignored/${index}`, "");
  await runWorker({ root, request, action: "cleanup", killAt: "removal-recorded", killAfterMs });
  const { state } = await worktrees.recover(request);
  expect(["ready", "removed"]).toContain(state);
  if (state === "removed") expect((await worktrees.recover(request, "recreate")).state).toBe("ready");
  write("work.txt");
  await new Promise((done) => setTimeout(done, 300));
  expect(existsSync(join(binding.path, "work.txt"))).toBe(true);
  expect((await worktrees.inspect(request)).state).toBe("ready");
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
