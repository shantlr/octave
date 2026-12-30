import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { attachmentMarker, cleanAttachments, listAttachments, prepareAttachments } from "../src/core/attachments.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const data = mkdtempSync(join(tmpdir(), "octave-attachments-"));
  roots.push(data);
  const cwd = join(data, "checkout");
  mkdirSync(cwd);
  const id = randomUUID();
  const name = 'a "quoted" file.txt';
  mkdirSync(join(data, "attachments", id), { recursive: true });
  writeFileSync(join(data, "attachments", id, name), "hello");
  const path = `.octave/attachments/${id}/${name}`;
  const prompt = `Read this\nAttachment: ${JSON.stringify(path)}`;
  return { data, cwd, path, prompt, id };
}

test("worktree attachments stay out of Git without hiding other .octave files", () => {
  const { data, cwd, path, prompt } = fixture();
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  prepareAttachments(data, cwd, prompt);
  prepareAttachments(data, cwd, prompt);
  expect(readFileSync(join(cwd, path), "utf8")).toBe("hello");
  writeFileSync(join(cwd, ".octave", "other"), "keep");
  expect(git("status", "--porcelain", "-uall")).toBe("?? .octave/other\n");
});

test("a link in a checkout cannot redirect attachment writes", () => {
  const { data, cwd, prompt } = fixture();
  const outside = join(data, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(cwd, ".octave"));
  expect(() => prepareAttachments(data, cwd, prompt)).toThrow();
  expect(existsSync(join(outside, "attachments"))).toBe(false);
});

test("pre-existing files under attachments stay visible to Git", () => {
  const { data, cwd, prompt } = fixture();
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  const folder = join(cwd, ".octave", "attachments");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "existing.txt"), "keep");
  prepareAttachments(data, cwd, prompt);
  expect(git("status", "--porcelain", "-uall")).toBe("?? .octave/attachments/existing.txt\n");
  git("add", ".");
  expect(git("ls-files")).toBe(".octave/attachments/existing.txt\n");
});

test("resending restores a changed working copy, even with trailing whitespace", () => {
  const { data, cwd, prompt, path } = fixture();
  prepareAttachments(data, cwd, prompt);
  writeFileSync(join(cwd, path), "changed");
  prepareAttachments(data, cwd, prompt + "  ");
  expect(readFileSync(join(cwd, path), "utf8")).toBe("hello");
});

test("cleanup only removes marked, unreferenced originals", () => {
  const { data, id } = fixture();
  const folder = join(data, "attachments", id);
  cleanAttachments(data, listAttachments(data), () => new Set());
  expect(existsSync(folder)).toBe(true);
  writeFileSync(join(folder, ".gitignore"), attachmentMarker(id));
  cleanAttachments(data, listAttachments(data), () => new Set([id]));
  expect(existsSync(folder)).toBe(true);
  cleanAttachments(data, listAttachments(data), () => new Set());
  expect(existsSync(folder)).toBe(false);
});

test("a file that arrives while Octave runs is never cleaned up", () => {
  const { data, id } = fixture();
  const before = listAttachments(data).filter((known) => known !== id);
  writeFileSync(join(data, "attachments", id, ".gitignore"), attachmentMarker(id));
  cleanAttachments(data, before, () => new Set());
  expect(existsSync(join(data, "attachments", id))).toBe(true);
});
