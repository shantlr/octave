import { freshFixture } from "./copies.ts";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Worktrees, WorktreeError, type WorktreeBinding, type WorktreeStep } from "../../src/worktrees/index.ts";
import { commitAll, git, makeDirty, recoverAll, runWorker, stateOf, type Fixture } from "./fixture.ts";

// Each test starts many Git processes, and other test files run at the same time.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let fixture: Fixture;
let worktrees: Worktrees;

beforeEach(() => {
  fixture = freshFixture();
  worktrees = new Worktrees({ root: fixture.root });
});
afterEach(() => {
  worktrees.close();
  fixture.remove();
});

async function codeOf(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    if (error instanceof WorktreeError) return error.code;
    throw error;
  }
  return undefined;
}

const adminFolder = ({ path }: WorktreeBinding) => join(fixture.repository, ".git", "worktrees", basename(path));
const read = ({ path }: WorktreeBinding, name = "price.txt") => readFileSync(join(path, name), "utf8");
const steps = ["recorded", "branch-created", "checkout-linked", "identity-saved", "files-written", "ready"] as const satisfies WorktreeStep[];

describe("a killed preparation", () => {
  test.each(steps)("continues after the step %s", async (killAt) => {
    const { root, request, repository } = fixture;
    const base = git(repository, "rev-parse", "main");
    makeDirty(repository);
    const before = stateOf(repository);
    expect((await runWorker({ root, request, action: "prepare", killAt })).signal).toBe("SIGKILL");
    expect((await worktrees.inspect(request)).state).toBe(killAt === "ready" ? "ready" : "unfinished");
    // The base was pinned before the first change.
    git(repository, "update-ref", "refs/heads/later", git(repository, "commit-tree", "-m", "Later", "main^{tree}"));

    const [inspection] = await recoverAll(worktrees);
    expect(inspection).toMatchObject({ state: "ready", issue: null, isLocked: false, head: base });
    const binding = await worktrees.prepare(request);
    expect(binding).toEqual(inspection?.binding);
    expect(git(binding.path, "status", "--porcelain", "--ignored")).toBe("");
    expect(git(repository, "worktree", "list").split("\n")).toHaveLength(2);
    expect(stateOf(repository)).toEqual(before);
  });

  test.each(steps)("can also continue with a repeated request after %s", async (killAt) => {
    const { root, request } = fixture;
    await runWorker({ root, request, action: "prepare", killAt });
    const answers = await Promise.all([runWorker({ root, request, action: "prepare" }), runWorker({ root, request, action: "prepare" })]);
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]?.value).toEqual(await worktrees.prepare(request));
  });

  test("does not take a branch that somebody made in the meantime", async () => {
    const { root, request, repository } = fixture;
    await runWorker({ root, request, action: "prepare", killAt: "recorded" });
    const { branch } = (await worktrees.inspect(request)).binding;
    git(repository, "branch", branch, "main");
    expect(await worktrees.recover(request)).toMatchObject({ state: "blocked", issue: { code: "branch-collision" } });
    expect((await worktrees.recover(request, "recreate")).issue?.code).toBe("branch-collision");
    git(repository, "branch", "-m", branch, "theirs");
    expect((await worktrees.recover(request)).state).toBe("ready");
  });

  test("does not take a folder that appeared in the meantime", async () => {
    const { root, request } = fixture;
    await runWorker({ root, request, action: "prepare", killAt: "branch-created" });
    const { path } = (await worktrees.inspect(request)).binding;
    mkdirSync(path, { recursive: true, mode: 0o700 });
    expect((await worktrees.recover(request)).issue?.code).toBe("directory-occupied");
    renameSync(path, `${path} theirs`);
    // Its parent was made by this test, with the mode that Octave needs.
    expect((await worktrees.recover(request)).issue?.code).toBeUndefined();
  });

  test("fills in missing files, and leaves unexpected ones alone", async () => {
    const { root, request } = fixture;
    await runWorker({ root, request, action: "prepare", killAt: "files-written" });
    const { binding } = await worktrees.inspect(request);
    rmSync(join(binding.path, "src"), { recursive: true });
    writeFileSync(join(binding.path, "price.txt"), "1");
    expect((await worktrees.recover(request)).issue?.code).toBe("files-uncertain");
    expect(read(binding)).toBe("1");

    renameSync(binding.path, join(fixture.folder, "set aside"));
    expect((await worktrees.recover(request)).issue?.code).toBe("checkout-missing");
    expect((await worktrees.recover(request, "recreate")).state).toBe("ready");
    expect(read(binding)).toBe("10\n");
    expect(read(binding, "src/a file.txt")).toBe("text\n");
  });

  test("waits while Git's own lock is there", async () => {
    const { root, request } = fixture;
    await runWorker({ root, request, action: "prepare", killAt: "identity-saved" });
    const { binding } = await worktrees.inspect(request);
    const lock = join(adminFolder(binding), "index.lock");
    writeFileSync(lock, "");
    expect((await worktrees.recover(request)).issue?.code).toBe("index-locked");
    expect(existsSync(lock)).toBe(true);
    rmSync(lock);
    expect((await worktrees.recover(request)).state).toBe("ready");
  });

  test("continues when the token was only half written", async () => {
    const { root, request } = fixture;
    await runWorker({ root, request, action: "prepare", killAt: "checkout-linked" });
    writeFileSync(join(adminFolder((await worktrees.inspect(request)).binding), "octave-token.new"), "123");
    expect((await worktrees.recover(request)).state).toBe("ready");
  });

  test("notices a worktree that Git had not put on its branch yet", async () => {
    const { root, request } = fixture;
    await runWorker({ root, request, action: "prepare", killAt: "checkout-linked" });
    writeFileSync(join(adminFolder((await worktrees.inspect(request)).binding), "HEAD"), `${"0".repeat(40)}\n`);
    expect((await worktrees.recover(request)).issue?.code).toBe("creation-damaged");
  });

  test("can be given up before anything was made, and asked for again", async () => {
    const { root, request } = fixture;
    await runWorker({ root, request, action: "prepare", killAt: "recorded" });
    expect((await worktrees.cleanup(request)).state).toBe("removed");
    await worktrees.prepare(request);
  });

  test("reports what Git itself left half-made", async () => {
    const { root, request } = fixture;
    await runWorker({ root, request, action: "prepare", killAt: "checkout-linked" });
    const { binding } = await worktrees.inspect(request);
    // Git writes the lock first and these files later.
    for (const name of ["gitdir", "HEAD", "commondir"]) rmSync(join(adminFolder(binding), name));
    expect((await worktrees.recover(request)).issue?.code).toBe("creation-damaged");
    rmSync(adminFolder(binding), { recursive: true });
    renameSync(binding.path, join(fixture.folder, "set aside"));
    expect((await worktrees.recover(request)).state).toBe("ready");
  });
});

describe("a checkout that is not what it was", () => {
  let binding: WorktreeBinding;
  beforeEach(async () => {
    binding = await worktrees.prepare(fixture.request);
  });

  async function expectBlocked(code: string) {
    const { request } = fixture;
    expect(await worktrees.inspect(request)).toMatchObject({ state: "blocked", issue: { code } });
    expect(await worktrees.recover(request)).toMatchObject({ state: "blocked", issue: { code } });
    expect(await codeOf(worktrees.prepare(request))).toBe(code);
    expect(await codeOf(worktrees.openWriter(request))).toBe(code);
    expect(await codeOf(worktrees.cleanup(request))).toBe("cleanup-refused");
  }

  test("missing: recreate brings back commits and staged edits", async () => {
    writeFileSync(join(binding.path, "price.txt"), "11\n");
    const commit = commitAll(binding.path, "Work");
    writeFileSync(join(binding.path, "price.txt"), "staged\n");
    git(binding.path, "add", "price.txt");
    rmSync(binding.path, { recursive: true });
    await expectBlocked("checkout-missing");
    expect(existsSync(binding.path)).toBe(false);

    expect(await worktrees.recover(fixture.request, "recreate")).toMatchObject({ state: "ready", head: commit, binding });
    expect(read(binding)).toBe("staged\n");
    expect(git(binding.path, "status", "--porcelain")).toBe("M  price.txt");
  });

  test("missing with a file that was hidden from Git: recreate writes all files", async () => {
    git(binding.path, "update-index", "--skip-worktree", "price.txt");
    rmSync(binding.path, { recursive: true });
    expect((await worktrees.recover(fixture.request, "recreate")).state).toBe("ready");
    expect(read(binding)).toBe("10\n");
  });

  test("a repository from a backup can be accepted, and a clone cannot", async () => {
    const { folder, repository, request } = fixture;
    const original = join(folder, "original");
    renameSync(repository, original);
    git(folder, "clone", "--quiet", original, repository);
    await expectBlocked("repository-replaced");
    expect(await codeOf(worktrees.recover(request, "accept-repository"))).toBe("resolution-not-applicable");
    rmSync(repository, { recursive: true });
    cpSync(original, repository, { recursive: true });
    await expectBlocked("repository-replaced");
    expect((await worktrees.recover(request, "accept-repository")).state).toBe("ready");
  });

  test("missing in the middle of a merge: recreate shows the conflicts again", async () => {
    const { repository, request } = fixture;
    writeFileSync(join(repository, "price.txt"), "20\n");
    git(repository, "rm", "--quiet", "src/a file.txt");
    commitAll(repository, "Theirs");
    writeFileSync(join(binding.path, "price.txt"), "30\n");
    writeFileSync(join(binding.path, "src", "a file.txt"), "ours\n");
    commitAll(binding.path, "Ours");
    expect(() => git(binding.path, "merge", "main")).toThrow();
    const status = git(binding.path, "status", "--porcelain");
    rmSync(binding.path, { recursive: true });

    expect((await worktrees.recover(request, "recreate")).state).toBe("ready");
    expect(git(binding.path, "status", "--porcelain")).toBe(status);
    expect(read(binding)).toMatch(/<{7}[^]*30\n={7}\n20\n>{7}/);
    expect(read(binding, "src/a file.txt")).toBe("ours\n");
  });

  test("missing and pruned: recreate uses the branch", async () => {
    writeFileSync(join(binding.path, "price.txt"), "11\n");
    const commit = commitAll(binding.path, "Work");
    rmSync(binding.path, { recursive: true });
    git(fixture.repository, "worktree", "prune");
    expect((await worktrees.inspect(fixture.request)).issue?.code).toBe("checkout-missing");
    expect(await worktrees.recover(fixture.request, "recreate")).toMatchObject({ state: "ready", head: commit });
    expect(read(binding)).toBe("11\n");
  });

  test("missing, and its branch is checked out elsewhere or gone", async () => {
    const { repository, request, folder } = fixture;
    rmSync(binding.path, { recursive: true });
    git(repository, "worktree", "prune");
    git(repository, "worktree", "add", "--quiet", join(folder, "elsewhere"), binding.branch);
    expect((await worktrees.recover(request, "recreate")).issue?.code).toBe("branch-in-use");
    git(repository, "worktree", "remove", join(folder, "elsewhere"));
    git(repository, "branch", "-D", binding.branch);
    expect((await worktrees.recover(request, "recreate")).issue?.code).toBe("branch-missing");
    expect((await worktrees.inspect(request)).issue?.code).toBe("checkout-missing");
  });

  test.each(steps.slice(2, 5))("a killed recreate continues after %s", async (killAt) => {
    const { root, request, repository } = fixture;
    writeFileSync(join(binding.path, "price.txt"), "11\n");
    commitAll(binding.path, "Work");
    rmSync(binding.path, { recursive: true });
    git(repository, "worktree", "prune");
    expect((await runWorker({ root, request, action: "recover", resolution: "recreate", killAt })).signal).toBe("SIGKILL");
    expect((await worktrees.recover(request)).state).toBe("ready");
    expect(read(binding)).toBe("11\n");
  });

  test("replaced by a plain folder, a clone or a link", async () => {
    const aside = join(fixture.folder, "set aside");
    renameSync(binding.path, aside);
    mkdirSync(binding.path);
    writeFileSync(join(binding.path, "mine.txt"), "mine");
    await expectBlocked("checkout-replaced");
    expect(await codeOf(worktrees.recover(fixture.request, "recreate"))).toBe("resolution-not-applicable");
    expect(read(binding, "mine.txt")).toBe("mine");
    rmSync(binding.path, { recursive: true });

    git(fixture.folder, "clone", "--quiet", fixture.repository, binding.path);
    await expectBlocked("checkout-replaced");
    rmSync(binding.path, { recursive: true });

    symlinkSync(aside, binding.path);
    await expectBlocked("checkout-replaced");
    rmSync(binding.path);
    renameSync(aside, binding.path);
    expect((await worktrees.inspect(fixture.request)).state).toBe("ready");
  });

  test("replaced by another worktree with the same branch and path", async () => {
    git(fixture.repository, "worktree", "remove", binding.path);
    git(fixture.repository, "worktree", "add", "--quiet", binding.path, binding.branch);
    await expectBlocked("checkout-replaced");
  });

  test("replaced by its own copy: the person can accept it", async () => {
    const aside = join(fixture.folder, "set aside");
    renameSync(binding.path, aside);
    cpSync(aside, binding.path, { recursive: true });
    await expectBlocked("checkout-unconfirmed");
    expect((await worktrees.recover(fixture.request, "accept-checkout")).state).toBe("ready");
    expect(await codeOf(worktrees.recover(fixture.request, "accept-checkout"))).toBe("resolution-not-applicable");
  });

  test("moved with Git, and moved back", async () => {
    const elsewhere = join(fixture.folder, "elsewhere");
    git(fixture.repository, "worktree", "move", binding.path, elsewhere);
    await expectBlocked("checkout-moved");
    git(fixture.repository, "worktree", "move", elsewhere, binding.path);
    expect((await worktrees.inspect(fixture.request)).state).toBe("ready");
  });

  test("on another branch or on none", async () => {
    git(binding.path, "switch", "--quiet", "--detach");
    await expectBlocked("branch-changed");
    git(binding.path, "switch", "--quiet", "--create", "other");
    await expectBlocked("branch-changed");
    git(binding.path, "switch", "--quiet", binding.branch);
    expect((await worktrees.inspect(fixture.request)).state).toBe("ready");
  });

  test("a parent folder that became a link", async () => {
    const parent = dirname(binding.path);
    renameSync(parent, join(fixture.folder, "moved parent"));
    symlinkSync(join(fixture.folder, "moved parent"), parent);
    await expectBlocked("checkout-replaced");
  });
});

test("one broken repository does not hold up the others", async () => {
  const { folder, repository, request } = fixture;
  const second = join(folder, "second");
  git(folder, "clone", "--quiet", repository, second);
  await worktrees.prepare(request);
  const other = { ...request, repositoryId: "repo-2", location: second };
  await runWorker({ root: fixture.root, request: other, action: "prepare", killAt: "branch-created" });
  writeFileSync(join(repository, ".git", "config"), "[broken");
  expect(await recoverAll(worktrees)).toMatchObject([{ state: "blocked", issue: { code: "git-failed" } }, { state: "ready" }]);
});
