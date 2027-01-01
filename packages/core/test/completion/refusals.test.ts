import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { createRepository, git, write } from "../support/repository.ts";
import { commit, commitAndHead, eventually, head, stateOf } from "./fixture.ts";
import { blockOf, folder, merge, prepared } from "./setup.ts";

test.each([
  ["staged", (root: string) => { write(root, { "price.txt": "mine\n" }); git(root, "add", "price.txt"); }],
  ["unstaged", (root: string) => write(root, { "src/keep.txt": "mine\n" })],
  ["untracked", (root: string) => write(root, { "notes.txt": "mine\n" })],
])("leaves a destination with %s work alone, also when it appears after the look", async (_name, edit) => {
  const { octave, root, discussionId } = await prepared();
  const token = (await octave.preview(discussionId)).token!;
  edit(root);
  const before = stateOf(root);
  expect(await merge(octave, discussionId, { token })).toEqual({ status: "rejected", reason: "stale" });
  expect(await octave.preview(discussionId)).toMatchObject({ token: null, blocked: { code: "target-dirty", count: 1 } });
  expect(stateOf(root)).toEqual(before);
});

test("does not overwrite an ignored file of the person", async () => {
  const { octave, root, checkout, discussionId, start } = await prepared();
  write(checkout, { ".env": "theirs\n" });
  git(checkout, "add", "--force", ".env");
  git(checkout, "commit", "--quiet", "--message", "Add it");
  write(root, { ".env": "secret\n" });
  const before = stateOf(root);
  const refused = await merge(octave, discussionId);
  expect(refused).not.toHaveProperty("conflict");
  expect(refused).toMatchObject({ status: "rejected", reason: "not-merged", message: expect.stringContaining(".env") });
  expect(stateOf(root)).toEqual(before);
  expect(head(root, "main")).toBe(start);
  // It is no merge, so the next one is possible.
  rmSync(join(root, ".env"));
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
});

test("shows a conflict without leaving one behind, and asks the agent directly without changing the draft", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  const target = commitAndHead(root, { "price.txt": "20\n" });
  const before = [stateOf(root), stateOf(checkout)];
  expect(await octave.preview(discussionId)).toMatchObject({ token: null, result: null, commits: 1, blocked: { code: "conflicts", files: ["price.txt"], count: 1 } });
  expect([stateOf(root), stateOf(checkout)]).toEqual(before);
  const count = octave.agent.runs.length;
  octave.handle({ type: "draft.save", discussionId, text: "For later" });
  const ask = (version: string) => octave.complete({ type: "completion.ask-resolution", discussionId, submissionId: "resolve-1", version });
  expect(await ask("outdated")).toEqual({ status: "rejected", reason: "stale" });
  const version = (await octave.preview(discussionId)).conflict!.version;
  expect(await ask(version)).toMatchObject({ status: "accepted", duplicate: false });
  expect(await ask(version)).toMatchObject({ status: "accepted", duplicate: true });
  await eventually(() => octave.agent.runs.length === count + 1, "the agent");
  const { prompt } = octave.agent.runs.at(-1)!;
  expect(prompt).toContain(`Merge commit ${target} into this branch`);
  expect(prompt).not.toContain("price.txt");
  expect(prompt).not.toContain("For later");
  expect(octave.workspace().drafts[discussionId]).toBe("For later");

  expect(() => git(checkout, "merge", "main")).toThrow();
  expect(await blockOf(octave, discussionId)).toBe("checkout-busy");
  const source = commitAndHead(checkout, { "price.txt": "21\n" });
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
  expect(head(root, "main")).toBe(source);
});

test("asks once about the unfinished operation in the implementation checkout", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  const version = head(checkout);
  const ask = (submissionId: string) => octave.complete({ type: "completion.ask-check", discussionId, submissionId, version });
  commit(root, { "price.txt": "20\n" });
  expect(() => git(checkout, "merge", "main")).toThrow();
  const count = octave.agent.runs.length;
  octave.handle({ type: "draft.save", discussionId, text: "For later" });
  expect(await ask("check-1")).toMatchObject({ status: "accepted", duplicate: false });
  expect(await ask("check-1")).toMatchObject({ status: "accepted", duplicate: true });
  await eventually(() => octave.agent.runs.length === count + 1, "the agent");
  const { prompt } = octave.agent.runs.at(-1)!;
  expect(prompt).toContain(join(root, ".git"));
  expect(prompt).toContain(checkout);
  expect(prompt).toContain("read-only");
  expect(octave.workspace().drafts[discussionId]).toBe("For later");
  git(checkout, "merge", "--abort");
  expect(await ask("check-2")).toEqual({ status: "rejected", reason: "stale" });
  expect(octave.agent.runs).toHaveLength(count + 1);
});

test("names every other reason", async () => {
  const { octave, root, checkout, discussionId, source } = await prepared({ change: null });
  expect(await blockOf(octave, discussionId)).toBe("no-commits");
  write(checkout, { "new.txt": "1\n" });
  expect(await octave.preview(discussionId)).toMatchObject({ blocked: { code: "uncommitted", files: ["new.txt"] }, uncommitted: { count: 1 } });
  const tip = commitAndHead(checkout, { "price.txt": "11\n" });

  git(root, "switch", "--quiet", "--create", "aside");
  git(root, "branch", "--delete", "main");
  expect(await blockOf(octave, discussionId)).toBe("target-missing");
  git(root, "branch", "main", tip);
  expect(await blockOf(octave, discussionId)).toBe("already-contained");
  expect(octave.found(discussionId).completion).toBeNull();

  const unrelated = git(root, "commit-tree", "-m", "Other", `${source}^{tree}`).trim();
  git(root, "branch", "--force", "main", unrelated);
  expect(await blockOf(octave, discussionId)).toBe("unrelated-history");

  git(root, "branch", "--force", "main", source);
  const gone = join(folder, "gone");
  git(root, "worktree", "add", "--quiet", gone, "main");
  renameSync(gone, `${gone}-moved`);
  expect(await blockOf(octave, discussionId)).toBe("target-unavailable");
  // Another repository took the place.
  createRepository(gone, { a: "" });
  expect(await blockOf(octave, discussionId)).toBe("target-unavailable");
  rmSync(gone, { recursive: true });
  renameSync(`${gone}-moved`, gone);
  expect(await blockOf(octave, discussionId)).toBeUndefined();
  git(root, "switch", "--quiet", "--ignore-other-worktrees", "main");
  expect(await blockOf(octave, discussionId)).toBe("target-ambiguous");
  git(root, "switch", "--quiet", "aside");

  write(gone, { "price.txt": "9\n" });
  git(gone, "commit", "--quiet", "--all", "--message", "Clash");
  git(root, "branch", "clash", source);
  expect(() => git(gone, "-c", "sequence.editor=:", "rebase", "--quiet", "--exec", "false", source)).toThrow();
  expect(await blockOf(octave, discussionId)).toBe("conflicts");
  git(gone, "rebase", "--abort");
  git(gone, "reset", "--quiet", "--hard", source);

  commit(gone, { "src/new.txt": "1\n" });
  git(root, "config", "--unset", "user.name");
  git(root, "config", "--unset", "user.email");
  const { HOME, XDG_CONFIG_HOME } = process.env;
  try {
    process.env["HOME"] = folder;
    delete process.env["XDG_CONFIG_HOME"];
    expect(await blockOf(octave, discussionId)).toBe("identity-missing");
    git(root, "config", "user.name", "Person");
    expect((await octave.preview(discussionId)).blocked).toMatchObject({
      code: "identity-missing",
      message: expect.stringContaining('git config user.email ""'),
    });
  } finally {
    process.env["HOME"] = HOME;
    if (XDG_CONFIG_HOME !== undefined) process.env["XDG_CONFIG_HOME"] = XDG_CONFIG_HOME;
  }
  renameSync(checkout, `${checkout}-away`);
  expect(await blockOf(octave, discussionId)).toBe("checkout-unavailable");
  createRepository(checkout, { a: "" });
  expect(await blockOf(octave, discussionId)).toBe("checkout-unavailable");
});

test("a branch in the middle of a rebase counts as checked out", async () => {
  const { octave, root, discussionId } = await prepared();
  git(root, "switch", "--quiet", "--create", "topic");
  commit(root, { "topic.txt": "1\n" });
  git(root, "branch", "--force", "main", "topic~1");
  git(root, "switch", "--quiet", "main");
  commit(root, { "mine.txt": "1\n" });
  expect(() => git(root, "rebase", "--exec", "false", "topic")).toThrow();
  expect(await blockOf(octave, discussionId)).toBe("target-busy");
  git(root, "rebase", "--abort");
  expect(await blockOf(octave, discussionId)).toBeUndefined();
});

test("a changed file of Git LFS is not written as a pointer into the folder of the person", async () => {
  const { octave, discussionId } = await prepared({ change: { "big.bin": "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n" } });
  expect(await blockOf(octave, discussionId)).toBe("large-files");
});

test("while an agent works, nothing is merged, and after the merge no agent gets a message", async () => {
  const { octave, discussionId, source, root } = await prepared();
  const token = (await octave.preview(discussionId)).token!;
  octave.agent.waits = true;
  const say = (submissionId: string) => octave.handle({ type: "message.submit", discussionId, submissionId, text: "More", selection: sampleSelection });
  expect(say("one")).toMatchObject({ status: "accepted" });
  expect(await merge(octave, discussionId, { token })).toEqual({ status: "rejected", reason: "stale" });
  expect(await blockOf(octave, discussionId)).toBe("agent-working");
  await eventually(() => octave.agent.open.length > 0, "the agent");
  octave.agent.open[0]!();
  await eventually(async () => (await blockOf(octave, discussionId)) === undefined, "the end of the agent");
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
  expect(say("two")).toEqual({ status: "rejected", reason: "workspace-unavailable" });
  expect(octave.handle({ type: "implementation.decide", implementationId: octave.found(discussionId).id, choice: "recreate" })).toEqual({ status: "rejected", reason: "not-applicable" });
  expect(head(root, "main")).toBe(source);
});

test("a stale merge reports a conflict and resolution checks both tips", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  const token = (await octave.preview(discussionId)).token!;
  commit(root, { "price.txt": "20\n" });
  const conflict = (await octave.preview(discussionId)).conflict!;
  expect(conflict).toBeDefined();
  expect(await merge(octave, discussionId, { token })).toMatchObject({ reason: "stale", conflict });
  const ask = () => octave.complete({ type: "completion.ask-resolution", discussionId, submissionId: "resolve", version: conflict.version });
  commit(checkout, { "price.txt": "21\n" });
  expect(await ask()).toEqual({ status: "rejected", reason: "stale" });
});
