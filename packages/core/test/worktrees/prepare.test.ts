import { freshFixture } from "./copies.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Records } from "../../src/worktrees/records.ts";
import { Worktrees, WorktreeError, type WorktreeEvent, type WorktreesOptions } from "../../src/worktrees/index.ts";
import { commitAll, git, makeDirty, recoverAll, runWorker, stateOf, type Fixture } from "./fixture.ts";

// Each test starts many Git processes, and other test files run at the same time.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const checkoutRoot = process.platform === "darwin" ? "checkouts.noindex" : "checkouts";
let fixture: Fixture;
let open: Worktrees[];

beforeEach(() => {
  fixture = freshFixture();
  open = [];
});
afterEach(() => {
  for (const worktrees of open) worktrees.close();
  fixture.remove();
});

function start(options: Partial<WorktreesOptions> = {}) {
  const worktrees = new Worktrees({ root: fixture.root, ...options });
  open.push(worktrees);
  return worktrees;
}

async function codeOf(work: Promise<unknown> | (() => unknown)) {
  try {
    await (typeof work === "function" ? work() : work);
  } catch (error) {
    if (error instanceof WorktreeError) return error.code;
    throw error;
  }
  return undefined;
}

test("startup and retries keep both recorded layouts through creation, cleanup and recreation", async () => {
  const { root, request, repository } = fixture;
  const platform = vi.spyOn(os, "platform");
  try {
    const requests = [request, { ...request, implementationId: "peer" }];
    const interrupted = start({ afterStep(step) { if (step === "recorded") throw new Error("stop"); } });
    platform.mockReturnValue("linux");
    await expect(interrupted.prepare(request)).rejects.toThrow("stop");
    platform.mockReturnValue("darwin");
    await expect(interrupted.prepare(requests[1]!)).rejects.toThrow("stop");
    const resumed = start();
    const bindings = await Promise.all(requests.map((key) => resumed.prepare(key)));
    for (const [index, key] of requests.entries()) {
      const suffix = index === 0 ? "" : ".noindex";
      const binding = bindings[index]!;
      expect(dirname(dirname(binding.path))).toBe(join(root, "checkouts" + suffix));
      expect(binding.branch).toBe("octave/" + basename(binding.path));
      expect(await resumed.prepare(key)).toEqual(binding);
      await runWorker({ root, request: key, action: "cleanup", killAt: "removal-recorded" });
      expect((await start().recoverOne(key)).state).toBe("ready");
      await runWorker({ root, request: key, action: "cleanup", killAt: "checkout-set-aside" });
      const staging = join(root, "removing" + suffix);
      expect(statSync(staging).mode & 0o777).toBe(0o700);
      rmSync(join(staging, readdirSync(staging)[0]!, "price.txt"));
      for (let retry = 0; retry < 2; retry++) expect((await start().recoverOne(key)).state).toBe("removed");
      expect(git(repository, "rev-parse", binding.branch)).toBe(binding.base);
      rmSync(dirname(dirname(binding.path)), { recursive: true });
      expect(await resumed.recover(key, "recreate")).toMatchObject({ state: "ready", binding });
      expect((await resumed.inspect(requests[1 - index]!)).state).toBe("ready");
    }
  } finally {
    platform.mockRestore();
  }
});

test("a new checkout has its own branch at the base, and the original stays as it was", async () => {
  const { repository, root, request } = fixture;
  const base = git(repository, "rev-parse", "main");
  makeDirty(repository);
  const before = stateOf(repository);

  const binding = await start().prepare(request);

  expect(binding).toEqual({
    repository: { id: "repo-1", commonDir: join(repository, ".git") },
    implementationId: "impl-1",
    branch: expect.stringMatching(/^octave\/impl-1-[0-9a-f]{12}$/),
    baseRef: "refs/heads/main",
    base,
    path: expect.stringContaining(join(root, checkoutRoot)),
  });
  expect(git(binding.path, "status", "--porcelain", "--ignored")).toBe("");
  expect(git(binding.path, "branch", "--show-current")).toBe(binding.branch);
  expect(readFileSync(join(binding.path, "price.txt"), "utf8")).toBe("10\n");
  expect(git(repository, "worktree", "list", "--porcelain")).not.toContain("locked");
  expect(stateOf(repository)).toEqual(before);
});

test("records are private, and nothing else is in the root", async () => {
  await start().prepare(fixture.request);
  expect(readdirSync(fixture.root).sort()).toEqual([checkoutRoot, "worktree-records"]);
  for (const name of ["", checkoutRoot, "worktree-records"]) expect(statSync(join(fixture.root, name)).mode & 0o777).toBe(0o700);
  expect(statSync(join(fixture.root, "worktree-records", "records.db")).mode & 0o777).toBe(0o600);
});

test("a repeated request keeps the first base after the branch moved, and also after it was deleted", async () => {
  const { repository, request } = fixture;
  const worktrees = start();
  const first = await worktrees.prepare(request);
  writeFileSync(join(repository, "price.txt"), "20\n");
  const moved = commitAll(repository, "Second");

  expect(await worktrees.prepare({ ...request, baseRef: "refs/heads/main" })).toEqual(first);
  expect((await worktrees.prepare({ ...request, implementationId: "impl-2" })).base).toBe(moved);

  git(repository, "switch", "--quiet", "--create", "other");
  git(repository, "branch", "--quiet", "-D", "main");
  expect(await start().prepare(request)).toEqual(first);
});

test("work in the checkout does not stand in the way of a repeated request", async () => {
  const worktrees = start();
  const first = await worktrees.prepare(fixture.request);
  writeFileSync(join(first.path, "price.txt"), "11\n");
  commitAll(first.path, "Work");
  writeFileSync(join(first.path, "price.txt"), "12\n");
  expect(await worktrees.prepare(fixture.request)).toEqual(first);
  expect(readFileSync(join(first.path, "price.txt"), "utf8")).toBe("12\n");
});

test("requests at the same time in one process make one checkout", async () => {
  const worktrees = [start(), start()];
  const bindings = await Promise.all(Array.from({ length: 10 }, (_, index) => worktrees[index % 2]!.prepare(fixture.request)));
  for (const binding of bindings) expect(binding).toEqual(bindings[0]);
  expect(git(fixture.repository, "worktree", "list").split("\n")).toHaveLength(2);
});

test("processes that start together make one checkout for each implementation", async () => {
  const { root, request, repository } = fixture;
  const answers = await Promise.all(Array.from({ length: 8 }, (_, index) => runWorker({ root, request: { ...request, implementationId: `impl-${index % 2}` }, action: "prepare" })));
  expect(answers.map(({ error }) => error)).toEqual(Array(8).fill(undefined));
  expect(new Set(answers.map(({ value }) => JSON.stringify(value))).size).toBe(2);
  expect(git(repository, "worktree", "list").split("\n")).toHaveLength(3);
});

test("another base or repository for a known ID is a conflict", async () => {
  const { folder, repository, request } = fixture;
  const worktrees = start();
  await worktrees.prepare(request);
  git(repository, "branch", "other");
  const second = join(folder, "second");
  git(folder, "clone", "--quiet", repository, second);

  expect(await codeOf(worktrees.prepare({ ...request, baseRef: "other" }))).toBe("conflicting-request");
  expect(await codeOf(worktrees.prepare({ ...request, location: second }))).toBe("repository-mismatch");
  expect(await codeOf(worktrees.prepare({ ...request, repositoryId: "repo-2" }))).toBe("repository-mismatch");
});

test("IDs that look the same get different names, and no ID can leave the root", async () => {
  const worktrees = start();
  const ids = ["A b", "a-b", "../../escape", "--force", "é"];
  const bindings = await Promise.all(ids.map((implementationId) => worktrees.prepare({ ...fixture.request, implementationId })));
  expect(new Set(bindings.map(({ path }) => path.toLowerCase())).size).toBe(ids.length);
  for (const { path } of bindings) expect(path.startsWith(join(fixture.root, checkoutRoot))).toBe(true);
  for (const implementationId of ["", "a\nb", "x".repeat(201)]) expect(await codeOf(worktrees.prepare({ ...fixture.request, implementationId }))).toBe("invalid-id");
});

test("a base must be a local ref that names a commit", async () => {
  const { repository, request } = fixture;
  git(repository, "tag", "file", git(repository, "rev-parse", "main:price.txt"));
  git(repository, "tag", "v1");
  const worktrees = start();
  const expected = { nowhere: "base-missing", HEAD: "invalid-base", "--force": "base-missing", "main~1": "invalid-base", "refs/stash": "invalid-base", "": "invalid-base", "refs/tags/file": "base-not-a-commit", [`gone-3-g${git(repository, "rev-parse", "main")}`]: "base-missing" };
  for (const [baseRef, code] of Object.entries(expected)) expect([baseRef, await codeOf(worktrees.prepare({ ...request, baseRef }))]).toEqual([baseRef, code]);
  expect((await worktrees.prepare({ ...request, baseRef: "refs/tags/v1" })).base).toBe(git(repository, "rev-parse", "main"));
});

test("a refused request leaves nothing, and works once it is corrected", async () => {
  const { folder, request } = fixture;
  const empty = join(folder, "empty");
  mkdirSync(empty);
  git(empty, "init", "--quiet", "--initial-branch=main");
  const worktrees = start();
  expect(await codeOf(worktrees.prepare({ ...request, location: empty }))).toBe("base-unborn");
  expect(git(empty, "for-each-ref")).toBe("");
  writeFileSync(join(empty, "file"), "");
  commitAll(empty, "First");
  expect((await worktrees.prepare({ ...request, location: empty })).repository.commonDir).toBe(join(empty, ".git"));
});

test("unsafe locations and roots are refused", async () => {
  const { folder, repository, root, request } = fixture;
  const worktrees = start();
  expect(await codeOf(worktrees.prepare({ ...request, location: "my repository" }))).toBe("unsafe-path");
  expect(await codeOf(worktrees.prepare({ ...request, location: join(folder, "nowhere") }))).toBe("repository-missing");
  expect(await codeOf(worktrees.prepare({ ...request, location: folder }))).toBe("repository-unreadable");
  expect(await codeOf(worktrees.prepare({ ...request, location: join(repository, "src") }))).toBe("repository-unreadable");
  const { path } = await worktrees.prepare(request);
  expect(await codeOf(worktrees.prepare({ ...request, location: path, implementationId: "nested" }))).toBe("unsafe-path");

  expect(await codeOf(start({ root: join(repository, "data") }).prepare(request))).toBe("unsafe-path");
  expect(await codeOf(() => start({ root: "data" }))).toBe("unsafe-path");
  const open = join(folder, "open");
  mkdirSync(open);
  chmodSync(open, 0o777);
  expect(await codeOf(() => start({ root: open }))).toBe("unsafe-path");
  const linked = join(folder, "linked");
  mkdirSync(linked, { mode: 0o700 });
  symlinkSync(root, join(linked, "worktree-records"));
  expect(await codeOf(() => start({ root: linked }))).toBe("unsafe-path");
});

test("a link to the repository and one of its own worktrees lead to the same repository", async () => {
  const { folder, repository, request } = fixture;
  symlinkSync(repository, join(folder, "link"));
  git(repository, "worktree", "add", "--quiet", join(folder, "own worktree"), "-b", "own");
  const worktrees = start();
  const first = await worktrees.prepare(request);
  expect(await worktrees.prepare({ ...request, location: join(folder, "link") })).toEqual(first);
  expect(await worktrees.prepare({ ...request, location: join(folder, "own worktree") })).toEqual(first);
});

test("an existing branch or folder is never taken over", async () => {
  const { repository, request, folder } = fixture;
  // The names are the same in every root, so a first one tells them.
  const other = start({ root: join(folder, "other root") });
  const taken = await other.prepare(request);
  const worktrees = start();
  expect(await codeOf(worktrees.prepare(request))).toBe("branch-collision");
  expect(await codeOf(worktrees.inspect(request))).toBe("unknown-implementation");

  await other.cleanup(request);
  git(repository, "branch", "-m", taken.branch, "kept");
  const path = taken.path.replace("other root", "data root");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  writeFileSync(join(path, "mine.txt"), "mine");
  expect(await codeOf(worktrees.prepare(request))).toBe("directory-occupied");
  expect(readFileSync(join(path, "mine.txt"), "utf8")).toBe("mine");
  expect(git(repository, "branch", "--list", "octave/*")).toBe("");
});

test("a branch with an overlapping name is a collision", async () => {
  git(fixture.repository, "branch", "octave");
  expect(await codeOf(start().prepare(fixture.request))).toBe("branch-collision");
  git(fixture.repository, "branch", "-m", "octave", "renamed");
  await start().prepare(fixture.request);
});

test("hooks do not run, and variables of the caller do not lead to another repository", async () => {
  const { repository, request, folder } = fixture;
  for (const name of ["post-checkout", "reference-transaction"]) {
    writeFileSync(join(repository, ".git", "hooks", name), `#!/bin/sh\ntouch "${join(folder, name)}"\n`, { mode: 0o755 });
  }
  git(repository, "config", "hook.a=b.command", `touch "${join(folder, "configured")}"`);
  for (const event of ["post-checkout", "reference-transaction", "post-index-change"]) git(repository, "config", "--add", "hook.a=b.event", event);
  process.env["GIT_DIR"] = join(folder, "nowhere");
  try {
    await start().prepare(request);
  } finally {
    delete process.env["GIT_DIR"];
  }
  expect(existsSync(join(folder, "post-checkout"))).toBe(false);
  expect(existsSync(join(folder, "reference-transaction"))).toBe(false);
  expect(existsSync(join(folder, "configured"))).toBe(false);
});

test("another repository at the same place is noticed", async () => {
  const { repository, request, folder } = fixture;
  const worktrees = start();
  await worktrees.prepare(request);
  git(folder, "clone", "--quiet", "--no-hardlinks", repository, join(folder, "clone"));
  rmSync(repository, { recursive: true });
  expect((await worktrees.inspect(request)).issue?.code).toBe("repository-missing");
  git(folder, "clone", "--quiet", "--no-hardlinks", join(folder, "clone"), repository);
  expect((await worktrees.inspect(request)).issue?.code).toBe("repository-replaced");
  expect(await codeOf(worktrees.prepare(request))).toBe("repository-replaced");
  // The advice of the message works.
  await worktrees.prepare({ ...request, repositoryId: "repo-2" });
});

test("a root inside a working folder is refused, also when its Git folder is elsewhere", async () => {
  const { folder, request } = fixture;
  const separate = join(folder, "separate");
  git(folder, "init", "--quiet", "--initial-branch=main", `--separate-git-dir=${join(folder, "separate git")}`, separate);
  writeFileSync(join(separate, "file"), "");
  commitAll(separate, "First");
  expect(await codeOf(start({ root: join(separate, "data") }).prepare({ ...request, location: separate }))).toBe("unsafe-path");
  await start().prepare({ ...request, location: separate });
});

test.each([true, false])("a sparse original gives a complete checkout that stays complete (settings per worktree: %s)", async (isPerWorktree) => {
  const { repository, request } = fixture;
  git(repository, "sparse-checkout", "set", "--no-cone", "/price.txt");
  if (!isPerWorktree) {
    git(repository, "config", "core.sparseCheckout", "true");
    git(repository, "config", "--unset", "extensions.worktreeConfig");
  }
  const { path } = await start().prepare(request);
  git(path, "switch", "--quiet", "--create", "other");
  git(path, "reset", "--quiet", "--hard");
  expect(existsSync(join(path, "src", "a file.txt"))).toBe(true);
  expect(existsSync(join(repository, "src", "a file.txt"))).toBe(false);
});

// macOS refuses such names.
test.runIf(process.platform === "linux")("a file name that is not UTF-8 arrives unchanged", async () => {
  const { repository, request } = fixture;
  writeFileSync(Buffer.concat([Buffer.from(`${repository}/caf`), Buffer.from([0xe9])]), "x");
  commitAll(repository, "Latin-1");
  const worktrees = start();
  const { path } = await worktrees.prepare(request);
  expect(existsSync(Buffer.concat([Buffer.from(`${path}/caf`), Buffer.from([0xe9])]))).toBe(true);
  expect((await worktrees.cleanup(request)).state).toBe("removed");
});

test("records that cannot be read or are newer stop everything", async () => {
  const records = join(fixture.root, "worktree-records");
  mkdirSync(records, { recursive: true, mode: 0o700 });
  writeFileSync(join(records, "records.db"), "x".repeat(5000));
  expect(await codeOf(() => start())).toBe("records-unreadable");

  rmSync(join(records, "records.db"));
  const db = new DatabaseSync(join(records, "records.db"));
  db.exec("PRAGMA user_version = 99");
  db.close();
  expect(await codeOf(() => start())).toBe("records-newer");
});

test("records that another process is using are not called damaged", async () => {
  start();
  const folder = join(fixture.root, "worktree-records");
  const db = new DatabaseSync(join(folder, "records.db"));
  try {
    db.exec("BEGIN IMMEDIATE");
    // This connection holds the lock for the entire check. Retrying cannot help.
    expect(await codeOf(() => new Records(folder, 0).close())).toBe("busy");
  } finally {
    db.close();
  }
});

test("a moved data root is refused, and works again at its place", async () => {
  const { folder, root, request } = fixture;
  const first = start();
  const { path } = await first.prepare(request);
  first.close();
  open = [];
  const moved = join(folder, "moved root");
  renameSync(root, moved);
  const elsewhere = start({ root: moved });
  expect(await recoverAll(elsewhere)).toMatchObject([{ state: "blocked", issue: { code: "root-moved" } }]);
  expect(await codeOf(elsewhere.recover(request, "recreate"))).toBe("resolution-not-applicable");
  expect(existsSync(path)).toBe(false);
  elsewhere.close();
  open = [];
  renameSync(moved, root);
  expect((await start().inspect(request)).state).toBe("ready");
});

test("Git LFS files stay pointers, also without the program", async () => {
  const { repository, request } = fixture;
  writeFileSync(join(repository, "image.bin"), "pointer\n");
  writeFileSync(join(repository, ".gitattributes"), "*.bin filter=lfs\n");
  commitAll(repository, "Large file");
  for (const name of ["process", "smudge", "clean"]) git(repository, "config", `filter.lfs.${name}`, "octave-no-such-program");
  git(repository, "config", "filter.lfs.required", "true");
  const worktrees = start();
  const { path } = await worktrees.prepare(request);
  expect(readFileSync(join(path, "image.bin"), "utf8")).toBe("pointer\n");
  expect((await worktrees.cleanup(request)).state).toBe("removed");
});

test("a long operation of another process gives a clear answer", async () => {
  let pass = () => {};
  const waiting = new Promise<void>((done) => (pass = done));
  let reached = () => {};
  const started = new Promise<void>((done) => (reached = done));
  const slow = start({ afterStep: async (step) => { if (step === "recorded") { reached(); await waiting; } } }).prepare(fixture.request);
  await started;
  expect(await codeOf(start({ lockTimeoutMs: 50 }).prepare(fixture.request))).toBe("busy");
  pass();
  await slow;
});

test("diagnostics have no path, branch or text", async () => {
  const events: WorktreeEvent[] = [];
  const worktrees = start({ record: (event) => events.push(event) });
  const { path } = await worktrees.prepare(fixture.request);
  writeFileSync(join(path, "secret-name.txt"), "secret-content");
  writeFileSync(join(path, "price.txt"), "secret-content");
  expect(await codeOf(worktrees.cleanup(fixture.request))).toBe("cleanup-refused");
  expect(events.flatMap(({ step }) => step ?? [])).toEqual(["recorded", "branch-created", "checkout-linked", "identity-saved", "files-written", "ready"]);
  expect(events.at(-1)).toMatchObject({ operation: "cleanup", outcome: "refused", reason: "cleanup-refused", blockers: [{ code: "tracked-edits", count: 1 }, { code: "untracked-files", count: 1 }] });
  const text = JSON.stringify(events);
  for (const word of ["secret", "octave/", fixture.folder, "price"]) expect(text).not.toContain(word);
});

test("files that never look clean in Git do not stop a new checkout", async () => {
  const { repository, request } = fixture;
  writeFileSync(join(repository, "windows.txt"), "a\r\n");
  git(repository, "-c", "core.autocrlf=false", "add", "windows.txt");
  writeFileSync(join(repository, ".gitattributes"), "*.txt text\n");
  git(repository, "add", ".gitattributes");
  git(repository, "commit", "--quiet", "-m", "Mixed line ends");
  const worktrees = start();
  await worktrees.prepare(request);
  expect((await worktrees.inspect(request)).state).toBe("ready");
});

test("a repository has one ID, whichever of its checkouts names it, and looking it up writes nothing", async () => {
  const { repository, request } = fixture;
  const worktrees = start();
  const before = stateOf(repository);
  const proposed = await worktrees.repositoryIdFor(repository);
  expect(await worktrees.repositoryIdFor(repository)).toBe(proposed);
  expect(stateOf(repository)).toEqual(before);
  await worktrees.prepare(request);
  expect(await worktrees.repositoryIdFor(repository)).toBe(request.repositoryId);
  const other = `${repository}-other`;
  git(repository, "worktree", "add", "--quiet", "--detach", other);
  expect(await worktrees.repositoryIdFor(other)).toBe(request.repositoryId);
});
