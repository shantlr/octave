import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Worktrees, WorktreeError, type WorktreeBinding } from "../../src/worktrees/index.ts";
import { commitAll, createFixture, git, makeDirty, runWorker, stateOf, type Fixture } from "./fixture.ts";

// Each test starts many Git processes, and other test files run at the same time.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let fixture: Fixture;
let worktrees: Worktrees;
let binding: WorktreeBinding;

beforeEach(async () => {
  fixture = createFixture();
  worktrees = new Worktrees({ root: fixture.root });
  binding = await worktrees.prepare(fixture.request);
});
afterEach(() => {
  worktrees.close();
  fixture.remove();
});

const adminFolder = () => join(fixture.repository, ".git", "worktrees", basename(binding.path));
const asideFolder = () => join(fixture.root, "removing", readdirSync(join(fixture.root, "removing"))[0]!);
const write = (name: string, text = "text\n") => writeFileSync(join(binding.path, name), text);

/** The codes that stopped a cleanup. Also proves that the checkout is still there. */
async function blockersOf() {
  try {
    await worktrees.cleanup(fixture.request);
  } catch (error) {
    if (!(error instanceof WorktreeError) || error.code !== "cleanup-refused") throw error;
    expect(existsSync(binding.path)).toBe(true);
    return error.blockers.map(({ code }) => code);
  }
  return [];
}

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

test("only one writer at a time, and none during a cleanup", async () => {
  const { root, request } = fixture;
  const writer = await worktrees.openWriter(request);
  expect((await worktrees.inspect(request)).writer).toBe("active");
  await expect(worktrees.openWriter(request)).rejects.toMatchObject({ code: "writer-active" });
  expect(await blockersOf()).toEqual(["writer-active"]);
  await expect(runWorker({ root, request, action: "cleanup" })).resolves.toMatchObject({ error: "cleanup-refused" });
  expect(await worktrees.recover(request, "writer-stopped")).toMatchObject({ state: "blocked", issue: { code: "writer-active" } });
  expect(() => worktrees.close()).toThrow(WorktreeError);
  writer.release();
  writer.release();
  expect((await worktrees.inspect(request)).writer).toBe("none");
  expect(await blockersOf()).toEqual([]);
});

test("a writer hears which Git folders a commit needs, and they give no way to the person's own", async () => {
  const { repository, request } = fixture;
  const { gitFolders, release } = await worktrees.openWriter(request);
  const folders = gitFolders.map((folder) => relative(join(repository, ".git"), folder));
  expect(folders).toEqual(["objects", join("worktrees", basename(binding.path)), join("refs", "heads", "octave"), join("logs", "refs", "heads", "octave")]);

  // As in a sandbox: everything else of Git's folder is read-only.
  const closed = ["", "refs", "refs/heads", "logs", "logs/refs", "logs/refs/heads", "hooks", "worktrees"].map((name) => join(repository, ".git", name));
  for (const folder of closed) chmodSync(folder, 0o500);
  try {
    write("price.txt", "11\n");
    git(binding.path, "add", "price.txt");
    git(binding.path, "-c", "gc.auto=0", "-c", "maintenance.auto=false", "commit", "--quiet", "-m", "Work");
    expect(() => git(repository, "branch", "new")).toThrow();
  } finally {
    for (const folder of closed) chmodSync(folder, 0o700);
  }
  expect(git(repository, "rev-list", "--count", `main..${binding.branch}`)).toBe("1");
  release();
});

test("after a crash without a program inside, work continues without a question", async () => {
  const { root, request } = fixture;
  expect((await runWorker({ root, request, action: "open-writer" })).signal).toBe("SIGKILL");
  expect((await worktrees.inspect(request)).writer).toBe("unconfirmed");
  await expect(worktrees.openWriter(request)).rejects.toMatchObject({ code: "writer-unconfirmed" });
  expect(await blockersOf()).toEqual(["writer-unconfirmed"]);

  expect(await worktrees.recoverAll()).toMatchObject([{ state: "ready", writer: "none" }]);
  (await worktrees.openWriter(request)).release();
});

test("after a crash, an agent that is still running holds the checkout until it ends", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "open-writer" });
  const agent = spawn("sleep", ["60"], { cwd: binding.path });
  try {
    await new Promise((done) => agent.once("spawn", done));
    expect((await worktrees.recover(request)).writer).toBe("unconfirmed");
    await expect(worktrees.openWriter(request)).rejects.toMatchObject({ code: "writer-unconfirmed" });
    // The person can decide that it is only a terminal. Cleanup still sees it.
    expect((await worktrees.recover(request, "writer-stopped")).writer).toBe("none");
    expect(await blockersOf()).toEqual(["process-inside"]);
  } finally {
    agent.kill();
    await new Promise((done) => agent.once("close", done));
  }
});

test("another folder at the path says nothing about an agent that outlived a crash", async () => {
  const { root, request, folder } = fixture;
  await runWorker({ root, request, action: "open-writer" });
  renameSync(binding.path, join(folder, "set aside"));
  mkdirSync(binding.path);
  expect(await worktrees.recover(request)).toMatchObject({ writer: "unconfirmed", issue: { code: "checkout-replaced" } });
});

test("a diagnostic that fails does not take the release away", async () => {
  worktrees.close();
  worktrees = new Worktrees({ root: fixture.root, record: () => { throw new Error("disk full"); } });
  (await worktrees.openWriter(fixture.request)).release();
  expect((await worktrees.inspect(fixture.request)).writer).toBe("none");
});

test("a release that could not be saved can be repeated", async () => {
  const writer = await worktrees.openWriter(fixture.request);
  const other = new DatabaseSync(join(fixture.root, "worktree-records", "records.db"));
  other.exec("BEGIN IMMEDIATE");
  expect(() => writer.release()).toThrow();
  other.close();
  expect((await worktrees.inspect(fixture.request)).writer).toBe("active");
  writer.release();
  expect((await worktrees.inspect(fixture.request)).writer).toBe("none");
});

test("a program that works inside stops it", async () => {
  mkdirSync(join(binding.path, "src"), { recursive: true });
  const program = spawn("sleep", ["60"], { cwd: join(binding.path, "src") });
  // As in an app that was opened from Finder. The path of the fixture has an accent.
  for (const name of ["LANG", "LC_ALL", "LC_CTYPE"]) vi.stubEnv(name, undefined);
  try {
    await new Promise((done) => program.once("spawn", done));
    expect(await blockersOf()).toEqual(["process-inside"]);
  } finally {
    vi.unstubAllEnvs();
    program.kill();
    await new Promise((done) => program.once("close", done));
  }
  expect(await blockersOf()).toEqual([]);
});

test("a Git that Octave itself started is not somebody at work, but any other Git is", async () => {
  // Both wait for input, like a slow read of an open review.
  const reads = ["-C", binding.path, "cat-file", "--batch"];
  const programs = [spawn("/bin/sh", ["-c", 'git "$@"; true', "sh", ...reads]), spawn("git", reads)];
  const [foreign, own] = programs.map((program) => ({
    isInside: new Promise((done) => program.stdout.once("data", done)),
    end: () => new Promise((done) => program.once("exit", done).stdin.end()),
  }));
  for (const program of programs) program.stdin.write("HEAD\n");
  await Promise.all([foreign!.isInside, own!.isInside]);
  try {
    expect(await blockersOf()).toEqual(["process-inside"]);
  } finally {
    await foreign!.end();
  }
  try {
    // Without blockers, this also removes the checkout.
    expect(await blockersOf()).toEqual([]);
  } finally {
    await own!.end();
  }
});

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
  const { root, request, repository } = fixture;
  git(repository, "config", "status.showUntrackedFiles", "no");
  worktrees.close();
  worktrees = new Worktrees({ root, afterStep: (step) => { if (step === "checkout-set-aside") writeFileSync(join(asideFolder(), "late.txt"), "late"); } });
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
