import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "vitest";
import { commitAll, git, makeDirty, runWorker, stateOf } from "./fixture.ts";
import { adminFolder, asideFolder, binding, blockersOf, fixture, worktrees, write } from "./cleanup-setup.ts";

test("a clean checkout goes away, its branch and commits stay, and the original is untouched", async () => {
  const { repository, request } = fixture;
  write("price.txt", "11\n");
  const commit = commitAll(binding.path, "Work");
  makeDirty(repository);
  const before = stateOf(repository);

  expect(await worktrees.cleanup(request)).toMatchObject({ state: "removed", binding });
  expect(existsSync(binding.path)).toBe(false);
  expect(git(repository, "rev-parse", binding.branch)).toBe(commit);
  expect(git(repository, "worktree", "list").split("\n")).toHaveLength(1);
  expect(stateOf(repository)).toEqual(before);

  // Asking again changes nothing, and a new preparation does not bring it back by itself.
  expect((await worktrees.cleanup(request)).state).toBe("removed");
  await expect(worktrees.prepare(request)).rejects.toMatchObject({ code: "removed" });
  expect(await worktrees.recover(request, "recreate")).toMatchObject({ state: "ready", head: commit });
});

test("other stale worktrees of the repository are not pruned", async () => {
  const other = join(fixture.folder, "other");
  git(fixture.repository, "worktree", "add", "--quiet", other, "-b", "other");
  rmSync(other, { recursive: true });
  await worktrees.cleanup(fixture.request);
  expect(git(fixture.repository, "worktree", "list")).toContain("other");
});

test("edits, staged edits and untracked files each stop it, and ignored files do not", async () => {
  write("price.txt", "11\n");
  expect(await blockersOf()).toEqual(["tracked-edits"]);
  git(binding.path, "add", "price.txt");
  expect(await blockersOf()).toEqual(["tracked-edits"]);
  git(binding.path, "commit", "--quiet", "-m", "Work");

  write("new file.txt");
  expect(await blockersOf()).toEqual(["untracked-files"]);
  // The repository can hide them from a normal status.
  git(fixture.repository, "config", "status.showUntrackedFiles", "no");
  expect(await blockersOf()).toEqual(["untracked-files"]);
  rmSync(join(binding.path, "new file.txt"));

  mkdirSync(join(binding.path, "ignored"));
  write("ignored/.env", "secret");
  expect(await blockersOf()).toEqual([]);
  expect(existsSync(binding.path)).toBe(false);
});

test("edits that Git was told to ignore stop it", async () => {
  for (const [on, off] of [["--assume-unchanged", "--no-assume-unchanged"], ["--skip-worktree", "--no-skip-worktree"]] as const) {
    git(binding.path, "update-index", on, "price.txt");
    write("price.txt", "hidden\n");
    expect(git(binding.path, "status", "--porcelain")).toBe("");
    expect(await blockersOf()).toEqual(["hidden-edits-possible"]);
    write("price.txt", "10\n");
    git(binding.path, "update-index", off, "price.txt");
  }
  expect(await blockersOf()).toEqual([]);
});

test("an unfinished merge and refs of the checkout alone stop it", async () => {
  git(binding.path, "update-ref", "refs/worktree/mine", "HEAD");
  expect(await blockersOf()).toEqual(["private-refs"]);
  git(binding.path, "update-ref", "-d", "refs/worktree/mine");
  writeFileSync(join(adminFolder(), "MERGE_HEAD"), `${binding.base}\n`);
  expect(await blockersOf()).toEqual(["git-operation-unfinished"]);
});

test("a submodule that is set up stops it, and an empty one does not", async () => {
  const { folder, repository, request } = fixture;
  const library = join(folder, "library");
  git(folder, "clone", "--quiet", repository, library);
  git(repository, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "library");
  git(repository, "commit", "--quiet", "-m", "Submodule");

  const second = { ...request, implementationId: "impl-2" };
  await worktrees.prepare(second);
  expect((await worktrees.cleanup(second)).state).toBe("removed");

  const third = { ...request, implementationId: "impl-3" };
  const { path } = await worktrees.prepare(third);
  // Git's own status is silent about this one.
  writeFileSync(join(path, "library", "mine.txt"), "mine");
  await expect(worktrees.cleanup(third)).rejects.toMatchObject({ blockers: [{ code: "submodule-changes" }] });
  rmSync(join(path, "library", "mine.txt"));

  git(path, "-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init");
  await expect(worktrees.cleanup(third)).rejects.toMatchObject({ blockers: [{ code: "submodule-changes" }, { code: "submodule-data" }] });
  writeFileSync(join(path, "library", "price.txt"), "changed");
  await expect(worktrees.cleanup(third)).rejects.toMatchObject({ blockers: [{ code: "submodule-changes" }, { code: "submodule-data" }] });
  expect(readFileSync(join(path, "library", "price.txt"), "utf8")).toBe("changed");

  // Following the advice leads to a cleanup.
  git(path, "submodule", "--quiet", "deinit", "--force", "library");
  await expect(worktrees.cleanup(third)).rejects.toMatchObject({ blockers: [{ code: "submodule-data" }] });
  rmSync(join(repository, ".git", "worktrees", basename(path), "modules"), { recursive: true });
  expect((await worktrees.cleanup(third)).state).toBe("removed");
});

test("a checkout that somebody locked stays usable, and is not removed", async () => {
  git(fixture.repository, "worktree", "lock", "--reason", "external disk", binding.path);
  expect(await worktrees.inspect(fixture.request)).toMatchObject({ state: "ready", isLocked: true });
  expect(await blockersOf()).toEqual(["checkout-locked"]);
  expect(git(fixture.repository, "worktree", "list", "--porcelain")).toContain("locked external disk");
  git(fixture.repository, "worktree", "unlock", binding.path);
  expect(await blockersOf()).toEqual([]);
});

test("another folder that appeared after an interrupted cleanup stays", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "cleanup", killAt: "checkout-removed" });
  mkdirSync(binding.path);
  write("mine.txt", "mine");
  expect((await worktrees.recover(request)).state).toBe("removed");
  expect((await worktrees.recover(request, "recreate")).issue?.code).toBe("directory-occupied");
  expect(readFileSync(join(binding.path, "mine.txt"), "utf8")).toBe("mine");
});

test("what Git could not delete is left for the person", async () => {
  const { request, repository } = fixture;
  chmodSync(join(binding.path, "src"), 0o500);
  await expect(worktrees.cleanup(request)).rejects.toMatchObject({ code: "cleanup-leftover" });
  chmodSync(join(asideFolder(), "src"), 0o700);
  expect((await worktrees.recover(request)).issue?.code).toBe("cleanup-leftover");
  expect(existsSync(join(asideFolder(), "src", "a file.txt"))).toBe(true);

  rmSync(asideFolder(), { recursive: true });
  expect((await worktrees.recover(request)).state).toBe("removed");
  expect(git(repository, "rev-parse", binding.branch)).toBe(binding.base);
});

test("commits without a branch stop it, and replaced commits do not", async () => {
  write("price.txt", "11\n");
  commitAll(binding.path, "Work");
  git(binding.path, "commit", "--quiet", "--amend", "-m", "Better");
  git(binding.path, "switch", "--quiet", "--detach");
  write("price.txt", "12\n");
  const lost = commitAll(binding.path, "Lost");
  git(binding.path, "switch", "--quiet", binding.branch);
  expect(await blockersOf()).toEqual(["unsaved-commits"]);
  git(binding.path, "branch", "kept", lost);
  expect(await blockersOf()).toEqual([]);
});

test("a checkout that is gone together with its Git folder counts as removed, on request only", async () => {
  rmSync(binding.path, { recursive: true });
  git(fixture.repository, "worktree", "prune");
  expect((await worktrees.recover(fixture.request)).state).toBe("blocked");
  expect((await worktrees.cleanup(fixture.request)).state).toBe("removed");
});
