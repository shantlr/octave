import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { DiscardChecks } from "../../src/worktrees/index.ts";
import { adminFolder, asideFolder, binding, fixture, reopen, worktrees, write } from "./cleanup-setup.ts";
import { commitAll, git, makeDirty, recoverAll, runWorker, stateOf } from "./fixture.ts";

const always: DiscardChecks = { mayRemove: () => true, mayDeleteBranch: () => true };
const discard = (checks: Partial<DiscardChecks> = {}) => worktrees.discard(fixture.request, { ...always, ...checks });
const hasBranch = () => git(fixture.repository, "for-each-ref", `refs/heads/${binding.branch}`) !== "";

function expectGone() {
  expect(existsSync(binding.path)).toBe(false);
  expect(existsSync(adminFolder())).toBe(false);
  expect(readdirSync(join(fixture.root, "removing"))).toEqual([]);
  expect(git(fixture.repository, "worktree", "list").split("\n")).toHaveLength(1);
  expect(hasBranch()).toBe(false);
  expect(worktrees.leftOf(fixture.request)).toBe("nothing");
}

test("everything goes, whatever was not committed or merged, and the original is untouched", async () => {
  const { repository, request, folder } = fixture;
  write("price.txt", "11\n");
  commitAll(binding.path, "Only here");
  write("price.txt", "12\n");
  git(binding.path, "add", "price.txt");
  write("notes.txt");
  mkdirSync(join(binding.path, "ignored"));
  write("ignored/.env", "secret");
  const outside = join(folder, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "kept.txt"), "kept\n");
  symlinkSync(outside, join(binding.path, "link"));
  git(repository, "branch", "other");
  git(repository, "config", `branch.${binding.branch}.remote`, "origin");
  makeDirty(repository);
  git(repository, "update-ref", `refs/remotes/origin/${binding.branch}`, "main");
  const { config: _, ...before } = stateOf(repository);

  expect(await discard()).toBe(true);
  expectGone();
  expect(stateOf(repository)).toMatchObject(before);
  expect(readFileSync(join(outside, "kept.txt"), "utf8")).toBe("kept\n");
  expect(git(repository, "for-each-ref", "--format=%(refname)").split("\n")).toEqual(["refs/heads/main", "refs/heads/other", `refs/remotes/origin/${binding.branch}`]);
  expect(git(repository, "config", "--list")).not.toContain(binding.branch);

  // It never comes back by itself, and a branch that somebody makes with this name is not ours.
  expect((await worktrees.inspect(request)).state).toBe("discarded");
  await expect(worktrees.prepare(request)).rejects.toMatchObject({ code: "discarded" });
  await expect(worktrees.openWriter(request)).rejects.toMatchObject({ code: "discarded" });
  await expect(worktrees.recover(request, "recreate")).rejects.toMatchObject({ code: "resolution-not-applicable" });
  git(repository, "branch", binding.branch);
  expect(await discard()).toBe(true);
  expect(hasBranch()).toBe(true);
});

test("a checkout with a submodule, on another branch or in the middle of a merge goes too, and that branch stays", async () => {
  const { repository, folder } = fixture;
  const library = join(folder, "library");
  mkdirSync(library);
  git(library, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(library, "a.txt"), "1\n");
  commitAll(library, "First");
  git(binding.path, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", library, "library");
  commitAll(binding.path, "With a library");
  git(binding.path, "switch", "--quiet", "--create", "elsewhere");
  writeFileSync(join(adminFolder(), "MERGE_HEAD"), `${git(repository, "rev-parse", "main")}\n`);
  expect(await discard()).toBe(true);
  expectGone();
  expect(git(repository, "branch", "--list", "elsewhere")).not.toBe("");
});

test("an agent, a program, a lock of somebody and a folder of somebody else keep it", async () => {
  const { repository, request } = fixture;
  const writer = await worktrees.openWriter(request);
  await expect(discard()).rejects.toMatchObject({ code: "writer-active" });
  writer.release();

  const program = spawn("sleep", ["60"], { cwd: binding.path });
  await new Promise((done) => program.once("spawn", done));
  await expect(discard()).rejects.toMatchObject({ blockers: [{ code: "process-inside" }] });
  program.kill();
  await new Promise((done) => program.once("close", done));

  git(repository, "worktree", "lock", binding.path);
  await expect(discard()).rejects.toMatchObject({ blockers: [{ code: "checkout-locked" }] });
  git(repository, "worktree", "unlock", binding.path);

  expect(readFileSync(join(binding.path, "price.txt"), "utf8")).toBe("10\n");
  rmSync(binding.path, { recursive: true });
  mkdirSync(binding.path);
  write("theirs.txt");
  await expect(discard()).rejects.toMatchObject({ code: "checkout-replaced" });
  expect(existsSync(join(binding.path, "theirs.txt")) && hasBranch()).toBe(true);
});

test("a no before each step leaves the rest, and a branch in use waits", async () => {
  const { repository, request, folder } = fixture;
  expect(await discard({ mayRemove: () => false })).toBe(false);
  expect((await worktrees.inspect(request)).state).toBe("ready");

  expect(await discard({ mayDeleteBranch: () => false })).toBe(false);
  expect(existsSync(binding.path)).toBe(false);
  expect(worktrees.leftOf(request)).toBe("branch");
  // Until the branch is gone, the work can still come back.
  expect((await worktrees.recover(request, "recreate")).state).toBe("ready");

  expect(await discard({ mayDeleteBranch: () => false })).toBe(false);
  const other = join(folder, "other");
  git(repository, "worktree", "add", "--quiet", other, binding.branch);
  expect(await discard()).toBe(false);
  expect(hasBranch()).toBe(true);
  git(repository, "worktree", "remove", other);
  expect(await discard()).toBe(true);
  expectGone();
});

test("a checkout that somebody deleted is no reason to keep the branch", async () => {
  rmSync(binding.path, { recursive: true });
  expect(await discard()).toBe(true);
  expect(existsSync(adminFolder())).toBe(false);
  expect(hasBranch()).toBe(false);
});

test.each(["checkout-set-aside", "checkout-removed", "removed", "branch-deleted"] as const)("one that was killed at %s is finished by the next one, also after a new start", async (killAt) => {
  const { root, request } = fixture;
  write("price.txt", "11\n");
  expect((await runWorker({ root, request, action: "discard", killAt })).signal).toBe("SIGKILL");
  if (killAt === "checkout-set-aside") rmSync(join(asideFolder(), "src"), { recursive: true });
  // As a start of Octave does. It finds edits and stops there.
  await recoverAll(worktrees);
  expect(await discard()).toBe(true);
  expectGone();
});

test("Git's own folder was half gone when it was killed", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "discard", killAt: "checkout-set-aside" });
  rmSync(asideFolder(), { recursive: true });
  rmSync(join(adminFolder(), "octave-token"));
  expect(await discard()).toBe(true);
  expectGone();
});

test("files that cannot be deleted now are tried again, and the branch waits for them", async () => {
  write("src/a file.txt", "edited\n");
  chmodSync(join(binding.path, "src"), 0o500);
  await expect(discard()).rejects.toMatchObject({ code: "cleanup-leftover" });
  expect(hasBranch()).toBe(true);
  chmodSync(join(asideFolder(), "src"), 0o700);
  expect(await discard()).toBe(true);
  expectGone();
});

test.each(["recorded", "branch-created", "checkout-linked", "identity-saved"] as const)("a checkout whose creation was killed at %s goes too", async (killAt) => {
  const { root, repository, request } = fixture;
  const second = { ...request, implementationId: "impl-2" };
  await runWorker({ root, request: second, action: "prepare", killAt });
  // Nothing was made yet, so the person can start it again.
  expect(await worktrees.discard(second, always)).toBe(killAt !== "recorded");
  expect(git(repository, "for-each-ref", "--format=%(refname)", "refs/heads/octave")).toBe(`refs/heads/${binding.branch}`);
  expect(git(repository, "worktree", "list").split("\n")).toHaveLength(2);
  expect(worktrees.leftOf(second)).toBe("nothing");
  worktrees.close();
  reopen({});
  expect(await recoverAll(worktrees)).toHaveLength(killAt === "recorded" ? 1 : 2);
});
