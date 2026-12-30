import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrepareRequest, Resolution, Worktrees, WorktreeStep } from "../../src/worktrees/index.ts";

/** Without the configuration of whoever runs this, such as signed commits, and without packing objects in the background. */
const env = {
  PATH: process.env["PATH"],
  HOME: "/var/empty",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

export function git(folder: string, ...args: string[]) {
  return execFileSync("git", ["-C", folder, "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
}

export interface Fixture {
  folder: string;
  repository: string;
  root: string;
  request: PrepareRequest;
  remove: () => void;
}

export function initializeRepository(repository: string) {
  mkdirSync(join(repository, "src"), { recursive: true });
  git(repository, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(repository, "price.txt"), "10\n");
  writeFileSync(join(repository, "src", "a file.txt"), "text\n");
  writeFileSync(join(repository, ".gitignore"), "ignored/\n");
  commitAll(repository, "First");
}

/** A real repository with one commit. The spaces and the accent are there on purpose. */
export function createFixture(parent = tmpdir(), initialize = initializeRepository): Fixture {
  const folder = realpathSync.native(mkdtempSync(join(parent, "octave worktrees é ")));
  const repository = join(folder, "my repository");
  initialize(repository);
  return {
    folder,
    repository,
    root: join(folder, "data root"),
    request: { repositoryId: "repo-1", implementationId: "impl-1", location: repository, baseRef: "main" },
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}

export function commitAll(folder: string, message: string) {
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", message);
  return git(folder, "rev-parse", "HEAD");
}

/** Staged, unstaged and untracked work, as a person leaves it in the middle of something. */
export function makeDirty(repository: string) {
  writeFileSync(join(repository, "price.txt"), "staged\n");
  git(repository, "add", "price.txt");
  writeFileSync(join(repository, "price.txt"), "not staged\n");
  writeFileSync(join(repository, "notes.txt"), "untracked\n");
}

/** Everything of the person's checkout that must stay the same. The index is compared byte by byte. */
export function stateOf(repository: string) {
  const files = ["price.txt", "notes.txt", "src/a file.txt"].map((name) => join(repository, name));
  return {
    head: readFileSync(join(repository, ".git", "HEAD"), "utf8"),
    commit: git(repository, "rev-parse", "HEAD"),
    index: createHash("sha256").update(readFileSync(join(repository, ".git", "index"))).digest("hex"),
    status: git(repository, "--no-optional-locks", "status", "--porcelain"),
    files: files.map((file) => (existsSync(file) ? readFileSync(file, "utf8") : null)),
    stashes: git(repository, "stash", "list"),
    config: readFileSync(join(repository, ".git", "config"), "utf8"),
  };
}

export interface Job {
  root: string;
  request: PrepareRequest;
  action: "prepare" | "cleanup" | "discard" | "recover" | "open-writer";
  resolution?: Resolution;
  /** The process kills itself here, so nothing can tidy up. */
  killAt?: WorktreeStep;
  /** Let the next worktree command outlive the worker, waiting for the test to release it. */
  pauseGit?: "move" | "remove";
}

export interface Answer {
  value?: unknown;
  error?: string;
  signal: NodeJS.Signals | null;
}

/** Runs in a process of its own. */
export function runWorker(job: Job): Promise<Answer> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "worker.ts"), JSON.stringify(job)], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (part) => (output += part));
    child.on("error", reject);
    child.on("close", (_code, signal) => done({ ...(output && (JSON.parse(output) as object)), signal }));
  });
}

/** As a start of Octave does. */
export async function recoverAll(worktrees: Worktrees) {
  return Promise.all(worktrees.keys().map((key) => worktrees.recoverOne(key)));
}
