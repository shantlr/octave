import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { contains, findEffect } from "../../src/memory/lifecycle/git-evidence.ts";
import { createRepository, fingerprint, git, write } from "../support/repository.ts";

let root: string;
let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-effect-")));
  root = createRepository(join(folder, "shop"), { "price.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9\n", "with space [1].txt": "a\n", "logo.bin": Buffer.from([0, 1, 2, 3]) });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const at = (ref = "main") => git(root, "rev-parse", ref).trim();
const commit = (files: Record<string, string | Buffer>, message = "Change") => {
  write(root, files);
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", message);
  return at("HEAD");
};
/** Two commits on a branch, merged as asked. */
function merged(way: "--no-ff" | "--ff-only", { advances = way === "--no-ff" } = {}) {
  const before = at();
  git(root, "switch", "--quiet", "--create", "work");
  const one = commit({ "price.txt": "1\n2\n3\n4\nfive\n6\n7\n8\n9\n", "logo.bin": Buffer.from([0, 9, 9, 9]) }, "One");
  const two = commit({ "with space [1].txt": "b\n", "new.txt": "new\n" }, "Two");
  git(root, "switch", "--quiet", "main");
  if (advances) commit({ "other.txt": "other\n" }, "Other");
  git(root, "merge", "--quiet", way, "--no-edit", "work");
  return { before, one, two, source: two };
}
const effect = (change: { source: string; before: string }) => findEffect(root, { ...change, target: at() });

test.each(["--no-ff", "--ff-only"] as const)("%s: the change is there, also below later work", async (way) => {
  const change = merged(way);
  expect(await effect(change)).toEqual({ state: "present" });
  commit({ "price.txt": "0\n1\n2\n3\n4\nfive\n6\n7\n8\n9\n" });
  expect(await effect(change)).toEqual({ state: "present" });
});

test("a reverted merge counts, whatever its message says, and a revert of that brings it back", async () => {
  const change = merged("--no-ff");
  commit({ "price.txt": "0\n1\n2\n3\n4\nfive\n6\n7\n8\n9\n" }, "Moves every line");
  git(root, "revert", "--no-commit", "-m1", "HEAD~1");
  git(root, "commit", "--quiet", "--message", "Tidy up");
  const by = at();
  expect(await effect(change)).toEqual({ state: "reverted", by: [by] });
  git(root, "revert", "--no-edit", "HEAD");
  expect(await effect(change)).toEqual({ state: "present" });
});

test("after a fast-forward, each commit is taken back on its own", async () => {
  const change = merged("--ff-only");
  git(root, "revert", "--no-edit", change.one);
  const first = at();
  expect(await effect(change)).toEqual({ state: "partly-reverted", by: [first] });
  git(root, "revert", "--no-edit", change.two);
  expect(await effect(change)).toEqual({ state: "reverted", by: [first, at()] });
  git(root, "revert", "--no-edit", "HEAD");
  expect(await effect(change)).toEqual({ state: "partly-reverted", by: [first] });
});

test("a revert that had to be adapted is not claimed", async () => {
  const change = merged("--no-ff");
  commit({ "price.txt": "1\n2\n3\n4b\nfive\n6\n7\n8\n9\n" });
  commit({ "price.txt": "1\n2\n3\n4b\n5\n6\n7\n8\n9\n", "logo.bin": Buffer.from([0, 1, 2, 3]), "with space [1].txt": "a\n" });
  expect(await effect(change)).toEqual({ state: "present" });
});

test("a revert that arrives as a merge counts with the merge", async () => {
  const change = merged("--no-ff");
  git(root, "switch", "--quiet", "--create", "undo");
  git(root, "revert", "--no-edit", "-m1", "HEAD");
  git(root, "switch", "--quiet", "main");
  commit({ "third.txt": "third\n" });
  git(root, "merge", "--quiet", "--no-ff", "--no-edit", "undo");
  expect(await effect(change)).toEqual({ state: "reverted", by: [at()] });
});

test("words prove nothing: a commit that only says so, and one that takes back something similar", async () => {
  const change = merged("--no-ff");
  commit({ "notes.txt": "x\n" }, `Revert "Merge branch 'work'"\n\nThis reverts commit ${at()}.`);
  commit({ "price.txt": "1\n2\n3\n4\n5 \n6\n7\n8\n9\n", "logo.bin": Buffer.from([0, 1, 2, 3]) }, "Almost, but with a space");
  expect(await effect(change)).toEqual({ state: "present" });
});

test("work of the destination that the branch had taken in is not part of the change", async () => {
  const before = at();
  git(root, "switch", "--quiet", "--create", "work");
  commit({ "mine.txt": "mine\n" });
  git(root, "switch", "--quiet", "main");
  const foreign = commit({ "foreign.txt": "foreign\n" });
  git(root, "switch", "--quiet", "work");
  git(root, "merge", "--quiet", "--no-edit", "main");
  git(root, "switch", "--quiet", "main");
  git(root, "merge", "--quiet", "--ff-only", "work");
  git(root, "revert", "--no-edit", foreign);
  expect(await effect({ source: at("work"), before })).toEqual({ state: "present" });
});

test("settings of the repository change nothing, and nothing is written", async () => {
  const change = merged("--no-ff");
  git(root, "revert", "--no-edit", "-m1", "HEAD");
  const proof = join(folder, "ran");
  for (const [key, value] of [["diff.noprefix", "false"], ["diff.mnemonicPrefix", "true"], ["diff.context", "0"], ["diff.renames", "copies"], ["log.showSignature", "true"], ["log.decorate", "full"], ["color.ui", "always"], ["diff.external", `touch "${proof}"`], ["diff.x.textconv", `touch "${proof}"; cat`], ["core.fsmonitor", `touch "${proof}"`]]) git(root, "config", key!, value!);
  writeFileSync(join(root, ".git/info/attributes"), "*.txt diff=x\n");
  const files = fingerprint(folder);
  expect(await effect(change)).toEqual({ state: "reverted", by: [at()] });
  expect(fingerprint(folder)).toEqual(files);
});

test("a commit that is not there is an error, and never a no", async () => {
  await expect(contains(root, at(), "1".repeat(40))).rejects.toThrow();
  expect(await contains(root, at(), at())).toBe(true);
});

test("a commit without a change does not keep a whole reversion from being whole", async () => {
  const before = at();
  const one = commit({ "one.txt": "one\n" });
  const two = commit({ "two.txt": "two\n" });
  git(root, "commit", "--quiet", "--allow-empty", "--message", "Nothing");
  const source = at();
  git(root, "revert", "--no-edit", two);
  expect(await effect({ source, before })).toMatchObject({ state: "partly-reverted" });
  git(root, "revert", "--no-edit", one);
  expect(await effect({ source, before })).toMatchObject({ state: "reverted" });
});
