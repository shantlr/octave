import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, renameSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import * as processes from "../../src/worktrees/processes.ts";
import { WorktreeError } from "../../src/worktrees/index.ts";
import { git, recoverAll, runWorker } from "./fixture.ts";
import { binding, blockersOf, fixture, worktrees, write, reopen } from "./cleanup-setup.ts";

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

  expect(await recoverAll(worktrees)).toMatchObject([{ state: "ready", writer: "none" }]);
  (await worktrees.openWriter(request)).release();
});

test("a prompt takes the writer lock without confirming that leftover processes are safe", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "open-writer" });
  const agent = spawn("sleep", ["60"], { cwd: binding.path });
  try {
    await new Promise((done) => agent.once("spawn", done));
    expect(await worktrees.recover(request)).toMatchObject({ writer: "unconfirmed", processes: expect.arrayContaining([expect.objectContaining({ pid: agent.pid, command: "sleep" })]) });
    await expect(worktrees.openWriter(request)).rejects.toMatchObject({ code: "writer-unconfirmed" });
    const prompt = await worktrees.openWriter(request, "prompt");
    try {
      await expect(worktrees.openWriter(request, "prompt")).rejects.toMatchObject({ code: "writer-active" });
    } finally {
      prompt.release();
    }
    expect(await worktrees.recover(request)).toMatchObject({ writer: "unconfirmed" });
    // The person can decide that it is only a terminal. Cleanup still sees it.
    expect((await worktrees.recover(request, "writer-stopped")).writer).toBe("none");
    expect(await blockersOf()).toEqual(["process-inside"]);
  } finally {
    agent.kill();
    await new Promise((done) => agent.once("close", done));
  }
});

test("a failed process scan cannot unlock an interrupted checkout", async () => {
  const { root, request } = fixture;
  await runWorker({ root, request, action: "open-writer" });
  const scan = vi.spyOn(processes, "processesInside").mockResolvedValueOnce(undefined);
  try {
    const inspection = await worktrees.recover(request);
    expect(inspection.writer).toBe("unconfirmed");
    expect(inspection.processes).toBeUndefined();
    await expect(worktrees.openWriter(request)).rejects.toMatchObject({ code: "writer-unconfirmed" });
  } finally {
    scan.mockRestore();
  }
});

test("recovery checks the checkout again after a slow process scan", async () => {
  const { root, request, folder } = fixture;
  await runWorker({ root, request, action: "open-writer" });
  const scan = vi.spyOn(processes, "processesInside").mockImplementationOnce(async () => {
    renameSync(binding.path, join(folder, "set aside"));
    mkdirSync(binding.path);
    return [];
  });
  try {
    await expect(worktrees.recover(request)).resolves.toMatchObject({ state: "blocked", writer: "unconfirmed", issue: { code: "checkout-replaced" } });
  } finally {
    scan.mockRestore();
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
  reopen({ record: () => { throw new Error("disk full"); } });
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
