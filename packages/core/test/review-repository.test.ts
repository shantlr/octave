import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodeComment, ReviewSide } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { maxImageBytes, maxTextBytes } from "../src/review/files.ts";
import { inspectRepository } from "../src/review/git.ts";
import { similarity } from "../src/review/renames.ts";
import { Repository } from "../src/review/repository.ts";
import { createRepository, fingerprint, git, write } from "./support/repository.ts";

let folder: string;
let root: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-review-")));
  root = join(folder, "app");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const open = (path = root) => new Repository(path, new AbortController().signal);
const list = async (repository = open()) => (await repository.changes()).files.map(({ path, oldPath, status }) => [status, oldPath === null ? path : `${oldPath} > ${path}`].join(" "));
const read = async (path: string, repository = open()) => (await repository.file(path))!;
const poem = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";

test("staged, unstaged and untracked changes are compared with HEAD, and nothing is written", async () => {
  createRepository(root, { "staged.ts": "a\n", "unstaged.ts": "a\n", "both.ts": "a\n", "gone.ts": "gone\n", "staged-gone.ts": "also gone\n", "same.ts": "same\n", ".gitignore": "ignored/\n", "touched.ts": "t\n", "back.ts": "a\n", "sub/kept.ts": "k\n" });
  write(root, { "staged.ts": "b\n", "both.ts": "b\n", "staged-new.ts": "new\n", "back.ts": "staged only\n" });
  git(root, "add", "--all");
  git(root, "rm", "--quiet", "staged-gone.ts");
  write(root, { "unstaged.ts": "b\n", "both.ts": "c\n", "sub/untracked ü.ts": "new\n", "ignored/x.ts": "x\n", "back.ts": "a\n" });
  unlinkSync(join(root, "gone.ts"));
  utimesSync(join(root, "touched.ts"), 1, 1);
  const before = fingerprint(root);

  const repository = open();
  expect(await list(repository)).toEqual(["index-only back.ts", "changed both.ts", "deleted gone.ts", "deleted staged-gone.ts", "new staged-new.ts", "changed staged.ts", "new sub/untracked ü.ts", "changed unstaged.ts"]);
  expect(await repository.changes()).toMatchObject({ head: git(root, "rev-parse", "HEAD").trim(), branch: "main", omitted: 0 });
  expect(await read("both.ts", repository)).toMatchObject({ original: { type: "text", text: "a\n" }, current: { type: "text", text: "c\n" }, notices: ["partly-staged"] });
  expect(await read("gone.ts", repository)).toMatchObject({ original: { type: "text", text: "gone\n" }, current: { type: "absent", version: null } });
  expect(await read("sub/untracked ü.ts", repository)).toMatchObject({ original: { type: "absent", version: null }, current: { type: "text", text: "new\n" } });
  expect(await repository.file("same.ts")).toBeUndefined();
  expect(await repository.file("touched.ts")).toBeUndefined();
  expect(fingerprint(root)).toEqual(before);
});

test("renames are found whether they are staged or not", async () => {
  createRepository(root, { "old.ts": poem, "staged-old.ts": `${poem}nine\n`, "exact.ts": "exact\ncontent\n", "empty.ts": "", "other.ts": "something else\n" });
  git(root, "mv", "staged-old.ts", "staged-new.ts");
  renameSync(join(root, "exact.ts"), join(root, "exact-moved.ts"));
  unlinkSync(join(root, "old.ts"));
  unlinkSync(join(root, "empty.ts"));
  unlinkSync(join(root, "other.ts"));
  write(root, { "deep/new.ts": poem.replace("two", "2"), "empty-too.ts": "", "unlike.ts": "nothing in common\n" });
  const repository = open();
  expect(await list(repository)).toEqual(["renamed old.ts > deep/new.ts", "new empty-too.ts", "deleted empty.ts", "renamed exact.ts > exact-moved.ts", "deleted other.ts", "renamed staged-old.ts > staged-new.ts", "new unlike.ts"]);
  const file = await read("deep/new.ts", repository);
  expect(file).toMatchObject({ oldPath: "old.ts", original: { text: poem } });
  expect((await repository.changes()).files.find(({ path }) => path === "deep/new.ts")!.version).toBe(file.version);
  expect(similarity("a\nb\n", "a\nb\n")).toBe(1);
  expect(similarity("a\nb\n", "c\nd\n")).toBe(0);
});

test("a repository without a commit, and one without a branch", async () => {
  mkdirSync(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  write(root, { "a.ts": "a\n", "b.ts": "b\n" });
  git(root, "add", "a.ts");
  expect(await list()).toEqual(["new a.ts", "new b.ts"]);
  expect(await open().changes()).toMatchObject({ head: null, branch: "main" });
  git(root, "commit", "--quiet", "--message", "One");
  git(root, "checkout", "--quiet", "--detach");
  expect(await open().changes()).toMatchObject({ branch: null, files: [{ path: "b.ts" }] });
});

test("binary, large, linked and unusual files are named, not guessed", async () => {
  const large = Buffer.alloc(maxTextBytes + 10, "x\n");
  createRepository(root, { "image.png": Buffer.from([1, 0, 2]), "large.txt": large, "large-same.txt": large, "script.sh": "run\n", "crlf.txt": "a\nb\n", "end.txt": "a\n", "latin.txt": "a\n", "pointer.bin": "version https://git-lfs.github.com/spec/v1\noid sha256:1\n", "file": "was a file\n", "link": "was a file as well\n" });
  write(root, { "image.png": Buffer.from([1, 0, 3, 4]), "large.txt": `${large}more`, "many.txt": "\n".repeat(20_001), "crlf.txt": "a\r\nb\r\n", "end.txt": "a", "latin.txt": Buffer.from([0x61, 0xe9, 0x0a]), "pointer.bin": Buffer.from([0, 1]) });
  utimesSync(join(root, "large-same.txt"), 1, 1);
  chmodSync(join(root, "script.sh"), 0o755);
  unlinkSync(join(root, "file"));
  write(root, { "file/inside.ts": "x\n" });
  unlinkSync(join(root, "link"));
  symlinkSync("/etc/hosts", join(root, "link"));
  execFileSync("mkfifo", [join(root, "pipe")]);
  createRepository(join(root, "nested"), { "a.ts": "a\n" });

  const repository = open();
  expect(await list(repository)).toEqual(["changed crlf.txt", "changed end.txt", "deleted file", "new file/inside.ts", "changed image.png", "changed large.txt", "changed latin.txt", "changed link", "new many.txt", "unavailable nested", "changed pointer.bin", "changed script.sh"]);
  expect(await read("image.png", repository)).toMatchObject({ original: { type: "binary", bytes: 3 }, current: { type: "binary", bytes: 4 } });
  expect(await read("large.txt", repository)).toMatchObject({ original: { type: "large", bytes: large.length }, current: { type: "large", bytes: large.length + 4 } });
  expect(await read("many.txt", repository)).toMatchObject({ current: { type: "large", bytes: 20_001 } });
  expect(await read("link", repository)).toMatchObject({ original: { type: "text" }, current: { type: "link", text: "/etc/hosts" }, notices: ["type"] });
  expect(await read("nested", repository)).toMatchObject({ current: { type: "unavailable", reason: "repository" } });
  expect((await read("script.sh", repository)).notices).toEqual(["mode"]);
  expect((await read("crlf.txt", repository)).notices).toEqual(["line-endings"]);
  expect((await read("end.txt", repository)).notices).toEqual(["final-newline"]);
  expect((await read("latin.txt", repository)).notices).toEqual(["encoding"]);
  expect((await read("pointer.bin", repository)).notices).toEqual(["lfs-pointer"]);
});

test("conflicts, submodules, files without permission and a missing object", async () => {
  createRepository(join(folder, "library"), { "a.ts": "a\n" });
  createRepository(root, { "a.ts": "a\n", "secret.ts": "s\n", "lost.ts": "lost\n" });
  git(root, "submodule", "--quiet", "add", join(folder, "library"), "library");
  git(root, "commit", "--quiet", "--message", "Library");
  git(root, "checkout", "--quiet", "-b", "other");
  write(root, { "a.ts": "theirs\n" });
  git(root, "commit", "--quiet", "--all", "--message", "Theirs");
  git(root, "checkout", "--quiet", "main");
  write(root, { "a.ts": "ours\n" });
  git(root, "commit", "--quiet", "--all", "--message", "Ours");
  expect(() => git(root, "merge", "--quiet", "other")).toThrow();
  git(join(root, "library"), "commit", "--quiet", "--allow-empty", "--message", "Next");
  write(root, { "secret.ts": "changed\n", "lost.ts": "here\n" });
  chmodSync(join(root, "secret.ts"), 0o000);
  const id = git(root, "rev-parse", "HEAD:lost.ts").trim();
  rmSync(join(root, ".git/objects", id.slice(0, 2), id.slice(2)), { force: true });

  const repository = open();
  expect(await list(repository)).toEqual(["conflicted a.ts", "unavailable library", "changed lost.ts", "unavailable secret.ts"]);
  expect(await read("a.ts", repository)).toMatchObject({ original: { text: "ours\n" }, current: { text: expect.stringContaining("<<<<<<<") } });
  expect(await read("secret.ts", repository)).toMatchObject({ original: { text: "s\n" }, current: { type: "unavailable", reason: "no-permission" } });
  expect(await read("lost.ts", repository)).toMatchObject({ original: { type: "unavailable", reason: "missing-object" }, current: { text: "here\n" } });
  chmodSync(join(root, "secret.ts"), 0o644);
});

test("nothing outside of the repository is read, whatever a link points to", async () => {
  write(folder, { "outside/secret.txt": "secret\n", "outside/deep/secret.txt": "secret\n" });
  createRepository(root, { "dir/secret.txt": "mine\n", "a.ts": "a\n" });
  rmSync(join(root, "dir"), { recursive: true });
  symlinkSync(join(folder, "outside"), join(root, "dir"));
  symlinkSync(join(folder, "outside/secret.txt"), join(root, "file-link"));
  const repository = open();
  expect(await list(repository)).toEqual(["new dir", "unavailable dir/secret.txt", "new file-link"]);
  expect(await read("dir/secret.txt", repository)).toMatchObject({ current: { type: "unavailable", reason: "behind-link" } });
  expect(await read("file-link", repository)).toMatchObject({ current: { type: "link", text: join(folder, "outside/secret.txt") } });
  for (const path of ["../outside/secret.txt", "dir/deep/secret.txt", ".git/config", "/etc/hosts"]) expect(await repository.file(path)).toBeUndefined();
  expect(JSON.stringify([await read("dir", repository), await read("dir/secret.txt", repository), await read("file-link", repository)])).not.toContain("secret\\n");
});

test("programs that a repository names are never started", async () => {
  const mark = join(folder, "started");
  createRepository(root, { ".gitattributes": "*.x filter=evil diff=evil\n*.y filter=a=b\n", "a.x": "a\n", "b.y": "b\n", "c.ts": "c\n" });
  const program = join(folder, "program.sh");
  writeFileSync(program, `#!/bin/sh\ntouch "${mark}"\ncat\n`, { mode: 0o755 });
  // Git hands these to a shell, and the temporary folder can have a space in its path.
  const command = `"${program}"`;
  for (const [key, value] of [["filter.evil.clean", command], ["filter.evil.process", command], ["filter.evil.required", "true"], ["filter.a=b.clean", command], ["core.fsmonitor", command], ["diff.evil.textconv", command], ["diff.external", command], ["core.pager", command]] as const) git(root, "config", key, value);
  for (const hook of ["post-index-change", "fsmonitor-watchman"]) writeFileSync(join(root, ".git/hooks", hook), `#!/bin/sh\ntouch "${mark}"\n`, { mode: 0o755 });
  // Younger than the index, so Git would read them again to be sure.
  write(root, { "a.x": "b\n", "b.y": "c\n", "c.ts": "d\n" });
  rmSync(mark, { force: true });
  const before = fingerprint(root);
  const repository = open();
  expect(await list(repository)).toEqual(["changed a.x", "changed b.y", "changed c.ts"]);
  expect(await read("a.x", repository)).toMatchObject({ original: { text: "a\n" }, current: { text: "b\n" } });
  expect(existsSync(mark)).toBe(false);
  expect(fingerprint(root)).toEqual(before);
  // Without these precautions they are, so the check above can fail.
  try {
    execFileSync("git", ["status"], { cwd: root, stdio: "ignore" });
  } catch {}
  expect(existsSync(mark)).toBe(true);
});

test("the version follows the content: it changes with it and returns with it", async () => {
  createRepository(root, { "a.ts": "a\n" });
  const repository = open();
  const version = async (text: string) => {
    write(root, { "a.ts": text });
    return (await repository.changes()).files[0]?.version;
  };
  const first = await version("b\n");
  expect(await version("c\n")).not.toBe(first);
  expect(await version("b\n")).toBe(first);
  // A commit of something else changes nothing here.
  write(root, { "b.ts": "b\n" });
  git(root, "add", "b.ts");
  git(root, "commit", "--quiet", "--message", "Other");
  expect((await repository.changes()).files).toMatchObject([{ path: "a.ts", version: first }]);
  expect(await version("a\n")).toBeUndefined();
});

test("a comment knows whether its lines are still there", async () => {
  createRepository(root, { "a.ts": poem });
  write(root, { "a.ts": poem.replace("two", "2") });
  const repository = open();
  const file = await read("a.ts", repository);
  const comment = (side: ReviewSide, start: number, end: number, excerpt: string): CodeComment => ({ id: "c", discussionId: "d", repositoryId: "r", repositoryName: "app", path: "a.ts", side, start, end, excerpt, revision: { head: file.head, version: file[side].version! }, text: "Why?", isAdded: true });
  const current = comment("current", 2, 3, "2\nthree");
  const original = comment("original", 2, 2, "two");
  expect(await repository.check([current])).toEqual(["current"]);
  write(root, { "a.ts": `${poem.replace("two", "2")}nine\n` });
  expect(await repository.check([current])).toEqual(["file-changed"]);
  write(root, { "a.ts": `zero\n${poem.replace("two", "2")}` });
  expect(await repository.check([current])).toEqual(["lines-changed"]);
  expect(await repository.check([original])).toEqual(["current"]);
  git(root, "commit", "--quiet", "--all", "--message", "Next");
  expect(await repository.check([original])).toEqual(["lines-changed"]);
  unlinkSync(join(root, "a.ts"));
  expect(await repository.check([current])).toEqual(["unavailable"]);
});

test("a picked folder leads to its checkout, also in a linked worktree, and to nothing else", async () => {
  createRepository(root, { "src/a.ts": "a\n" });
  git(root, "worktree", "add", "--quiet", "-b", "side", join(folder, "side"));
  mkdirSync(join(folder, "plain"));
  git(folder, "init", "--quiet", "--bare", "bare.git");
  symlinkSync(root, join(folder, "shortcut"));
  expect(await inspectRepository(join(root, "src"))).toEqual({ status: "found", path: root, name: "app" });
  expect(await inspectRepository(join(folder, "shortcut"))).toEqual({ status: "found", path: root, name: "app" });
  expect(await inspectRepository(join(folder, "side"))).toMatchObject({ status: "found", name: "side" });
  expect(await inspectRepository(join(folder, "plain"))).toEqual({ status: "rejected", reason: "not-a-repository" });
  expect(await inspectRepository(join(folder, "bare.git"))).toEqual({ status: "rejected", reason: "not-a-repository" });
  expect(await inspectRepository(join(folder, "nowhere"))).toEqual({ status: "rejected", reason: "missing" });
  // A setting can name another folder as the working tree.
  git(root, "config", "core.worktree", join(folder, "plain"));
  expect(await inspectRepository(root)).toEqual({ status: "rejected", reason: "not-a-repository" });
  await expect(open().changes()).rejects.toMatchObject({ reason: "not-a-repository" });
  rmSync(root, { recursive: true });
  await expect(open().changes()).rejects.toMatchObject({ reason: "missing" });
});

test("a very long list is cut, and says so", async () => {
  createRepository(root, {});
  write(root, Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`${index}.ts`, "x\n"])));
  expect(await open().changes(10)).toMatchObject({ omitted: 2, files: { length: 10 } });
});

test("what a person changed stays in a list that is cut, and a file outside of it can still be opened", async () => {
  createRepository(root, { "z.ts": "z\n" });
  write(root, { "z.ts": "changed\n", ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`generated/${index}.js`, "x\n"])) });
  const { files, omitted } = await open().changes(10);
  expect(files).toHaveLength(10);
  expect(files.at(-1)).toMatchObject({ path: "z.ts", status: "changed" });
  expect(omitted).toBe(3);
  write(root, Object.fromEntries(Array.from({ length: 3010 }, (_, index) => [`many/${index}.js`, `${index}\n`])));
  const repository = open();
  const left = Array.from({ length: 3010 }, (_, index) => `many/${index}.js`);
  const listed = new Set((await repository.changes()).files.map(({ path }) => path));
  expect(await repository.file(left.find((path) => !listed.has(path))!)).toMatchObject({ status: "new" });
});

test("a name that only changes between upper and lower case is a rename", async () => {
  createRepository(root, { "Foo.ts": poem, "Dir/a.ts": "a\nb\n", "same.ts": "s\n" });
  git(root, "mv", "Foo.ts", "foo.ts");
  git(root, "mv", "Dir", "between");
  git(root, "mv", "between", "dir");
  expect(await list()).toEqual(["renamed Dir/a.ts > dir/a.ts", "renamed Foo.ts > foo.ts"]);
  expect(await read("foo.ts")).toMatchObject({ oldPath: "Foo.ts", original: { text: poem }, current: { text: poem } });
});

test("line endings that Git converts are no change, and other ones are", async () => {
  const windows = (text: string) => text.replaceAll("\n", "\r\n");
  createRepository(root, { "a.txt": poem, "edited.txt": poem, "raw.txt": poem, "auto.txt": poem, "binary.dat": "a\n", "old.txt": `${poem}nine\n`, ".gitattributes": "raw.txt -text\nauto.txt text=auto\n" });
  const all = { "a.txt": windows(poem), "edited.txt": windows(poem.replace("two", "2")), "raw.txt": windows(poem), "auto.txt": windows(poem), "binary.dat": "a\r\n\0" };
  write(root, all);
  // Only the attribute speaks for one of them.
  expect(await list()).toEqual(["changed a.txt", "changed binary.dat", "changed edited.txt", "changed raw.txt"]);
  git(root, "config", "core.autocrlf", "true");
  expect(await list()).toEqual(["changed binary.dat", "changed edited.txt", "changed raw.txt"]);
  expect((await read("edited.txt")).notices).toEqual([]);
  expect((await read("raw.txt")).notices).toEqual(["line-endings"]);
  unlinkSync(join(root, "old.txt"));
  write(root, { "new.txt": windows(`${poem}nine\n`) });
  expect(await list()).toContain("renamed old.txt > new.txt");
});

test("the permission to run a file counts only where Git trusts the disk", async () => {
  createRepository(root, { "run.sh": "run\n" });
  chmodSync(join(root, "run.sh"), 0o755);
  git(root, "commit", "--quiet", "--all", "--message", "Run");
  chmodSync(join(root, "run.sh"), 0o644);
  expect(await list()).toEqual(["changed run.sh"]);
  git(root, "config", "core.fileMode", "false");
  utimesSync(join(root, "run.sh"), 1, 1);
  expect(await list()).toEqual([]);
  write(root, { "run.sh": "other\n" });
  expect((await read("run.sh")).notices).toEqual([]);
});

test("a submodule has another version for each commit, and none of the outer repository", async () => {
  createRepository(join(folder, "library"), { "a.ts": "a\n" });
  createRepository(root, { "a.ts": "a\n" });
  git(root, "submodule", "--quiet", "add", join(folder, "library"), "library");
  git(root, "commit", "--quiet", "--message", "Library");
  const next = () => git(join(root, "library"), "commit", "--quiet", "--allow-empty", "--message", "Next");
  const version = async () => (await open().changes()).files.find(({ path }) => path === "library")?.version;
  expect(await version()).toBeUndefined();
  next();
  const first = await version();
  expect(first).toContain(git(join(root, "library"), "rev-parse", "HEAD").trim());
  next();
  expect(await version()).not.toBe(first);
  expect((await read("library")).current).toEqual({ type: "unavailable", reason: "repository", version: null });
});

test("a large file is known by its content", async () => {
  const large = Buffer.alloc(maxTextBytes + 10, "x\n");
  createRepository(root, { "big.bin": large });
  renameSync(join(root, "big.bin"), join(root, "moved.bin"));
  expect(await list()).toEqual(["renamed big.bin > moved.bin"]);
  write(root, { "new.bin": `${large}more` });
  const version = async () => (await open().changes()).files.find(({ path }) => path === "new.bin")!.version;
  const first = await version();
  utimesSync(join(root, "new.bin"), 1, 1);
  expect(await version()).toBe(first);
});

test("many renames leave time for other work, and are found once", async () => {
  const text = (name: string) => Array.from({ length: 400 }, (_, line) => `${name} has its own line ${line} with some more words\n`).join("");
  createRepository(root, Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`old/${index}.ts`, text(`o${index}`)])));
  rmSync(join(root, "old"), { recursive: true });
  write(root, Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`new/${index}.ts`, index === 7 ? `${text("o7")}one more\n` : text(`n${index}`)])));
  const repository = open();
  let [last, longest] = [performance.now(), 0];
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 1);
  expect(await list(repository)).toContain("renamed old/7.ts > new/7.ts");
  clearInterval(timer);
  expect(longest).toBeLessThan(250);
  const startedAt = performance.now();
  await repository.changes();
  expect(performance.now() - startedAt).toBeLessThan(1000);
});

test("many comments are checked with a few Git processes", async () => {
  createRepository(root, { "a.ts": poem });
  write(root, { "a.ts": poem.replace("two", "2") });
  const repository = open();
  const file = await read("a.ts", repository);
  const comments = Array.from({ length: 60 }, (_, index): CodeComment => ({ id: `c${index}`, discussionId: "d", repositoryId: "r", repositoryName: "app", path: "a.ts", side: index % 2 ? "original" : "current", start: 3, end: 3, excerpt: "three", revision: { head: file.head, version: file[index % 2 ? "original" : "current"].version! }, text: "Why?", isAdded: true }));
  const [log, path] = [join(folder, "log"), process.env["PATH"]!];
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  mkdirSync(join(folder, "bin"));
  writeFileSync(join(folder, "bin/git"), `#!/bin/sh\necho x >> "${log}"\nexec "${real}" "$@"\n`, { mode: 0o755 });
  process.env["PATH"] = `${join(folder, "bin")}:${path}`;
  try {
    expect(await repository.check(comments)).toEqual(comments.map(() => "current"));
  } finally {
    process.env["PATH"] = path;
  }
  expect(readFileSync(log, "utf8").split("\n").length - 1).toBeLessThan(6);
});

test("a picture is known by its content, up to a limit of its own", async () => {
  const png = (size: number) => Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(size)]);
  createRepository(root, { "a.png": png(5) });
  write(root, { "a.png": png(2 * maxTextBytes), "b.png": png(maxImageBytes), "text.png": "only text\n", "unnamed": png(1) });
  const repository = open();
  const file = await read("a.png", repository);
  expect(file).toMatchObject({ original: { type: "image", mediaType: "image/png", bytes: 13, data: png(5).toString("base64") }, current: { type: "image", bytes: 2 * maxTextBytes + 8 }, notices: [] });
  expect((await repository.changes()).files.find(({ path }) => path === "a.png")!.version).toBe(file.version);
  expect((await read("b.png", repository)).current).toMatchObject({ type: "large" });
  expect((await read("text.png", repository)).current).toMatchObject({ type: "text" });
  expect((await read("unnamed", repository)).current).toMatchObject({ type: "image" });
});

test("the first read rechecks changed content and HEAD before using a listing", async () => {
  createRepository(root, { "a.ts": "base" });
  const repository = open();
  write(root, { "a.ts": "edit" });
  await repository.changes(undefined, "first");
  write(root, { "a.ts": "base" });
  expect(await repository.file("a.ts", "first")).toBeUndefined();

  write(root, { "a.ts": "new" });
  await repository.changes(undefined, "next");
  git(root, "add", "a.ts");
  git(root, "commit", "-m", "New base");
  expect(await repository.file("a.ts", "next")).toBeUndefined();
});
