import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { git, write } from "../support/repository.ts";
import { commitAndHead, eventually, head, mergeAndDie } from "./fixture.ts";
import { cleaned, close, folder, known, merge, open, parentsOf, prepared } from "./setup.ts";

test("removes the checkout after the merge and keeps the branch, the history and the comparison", async () => {
  const { octave, root, checkout, branch, discussionId, source } = await prepared();
  write(checkout, { "node_modules/a.js": "1" });
  expect(await merge(octave, discussionId, { removesCheckout: true })).toMatchObject({ status: "merged" });
  await cleaned(octave, discussionId);
  expect(octave.found(discussionId).completion!.cleanup).toEqual({ state: "removed", issue: null });
  expect(existsSync(checkout)).toBe(false);
  expect(git(root, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  expect(head(root, branch)).toBe(source);
  expect(octave.workspace().entries.some((entry) => entry.discussionId === discussionId)).toBe(true);
  expect(await octave.complete({ type: "completion.files", discussionId })).toMatchObject({ status: "loaded", changes: { files: [{ path: "price.txt" }] } });
  await close(octave);
  const again = open();
  await again.core.readImplementation({ type: "implementation.look", repositoryId: again.workspace().repositories[0]!.id });
  await eventually(async () => (await again.look(discussionId)).status === "started", "the start");
  expect(again.found(discussionId)).toMatchObject({ issue: null, completion: { status: "merged", cleanup: { state: "removed" } } });
  expect(existsSync(checkout)).toBe(false);
});

test("a path of an implementation leads into its checkout, and nowhere else once that is gone", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  const find = (path: string) => octave.core.review.read({ type: "review.locate", discussionId, path });
  for (const path of ["price.txt", join(checkout, "price.txt")]) expect(await find(path)).toMatchObject({ status: "found", kind: "file", path: join(checkout, "price.txt"), isOutside: false });
  expect(await find("src/")).toMatchObject({ kind: "folder", path: join(checkout, "src") });
  expect(await find(join(root, "price.txt"))).toMatchObject({ path: join(root, "price.txt"), isOutside: true });
  await merge(octave, discussionId, { removesCheckout: true });
  await cleaned(octave, discussionId);
  for (const path of ["price.txt", join(checkout, "price.txt")]) expect(await find(path)).toEqual({ status: "missing" });
});

test("a preserved screenshot survives cleanup", async () => {
  const { octave, checkout, discussionId } = await prepared({ change: { ".gitignore": "evidence/\n" } });
  const path = join(checkout, "evidence/panel.png");
  write(checkout, { "evidence/panel.png": Buffer.from("GIF89a-test") });
  const preview = { type: "review.preview", discussionId, entryId: "reply", path } as const;
  const image = await octave.core.review.read(preview);
  expect(image).toMatchObject({ type: "image" });
  await merge(octave, discussionId, { removesCheckout: true });
  await cleaned(octave, discussionId);
  expect(existsSync(checkout)).toBe(false);
  await close(octave);
  expect(await open().core.review.read(preview)).toEqual(image);
});

test("an image that was not saved yet is saved before its checkout is removed", async () => {
  const { octave, checkout, discussionId } = await prepared({ change: { ".gitignore": "evidence/\n" } });
  const path = "evidence/panel.png";
  octave.agent.says = `![Panel](${path})`;
  octave.handle({ type: "message.submit", discussionId, submissionId: "panel", text: "Show it", selection: sampleSelection });
  const entry = () => octave.workspace().entries.find(({ text, role }) => role === "agent" && text.includes(path));
  await eventually(() => octave.workspace().runs.every((run) => run.discussionId !== discussionId || run.status === "completed") && entry() !== undefined, "the reply");
  // Created after the reply ended, and nobody looks at it.
  await new Promise((done) => setTimeout(done, 100));
  write(checkout, { [path]: Buffer.from("GIF89a-test") });
  expect(await merge(octave, discussionId, { removesCheckout: true })).toMatchObject({ status: "merged" });
  await cleaned(octave, discussionId);
  expect(existsSync(checkout)).toBe(false);
  expect(await octave.core.review.read({ type: "review.preview", discussionId, entryId: entry()!.id, path, image: "inline" })).toMatchObject({ type: "image" });
});

test("removes the checkout with everything that Git ignores, without another question", async () => {
  const { octave, root, checkout, discussionId, source } = await prepared({ change: { "price.txt": "11\n", ".gitignore": ".env\nnode_modules/\ntest-reports/\n" } });
  write(checkout, { ".env": "secret\n", "node_modules/a.js": "1", "test-reports/screenshots/a.png": "1" });
  expect(await merge(octave, discussionId, { removesCheckout: true })).toMatchObject({ status: "merged" });
  await cleaned(octave, discussionId);
  expect(octave.found(discussionId).completion).toMatchObject({ status: "merged", cleanup: { state: "removed", issue: null } });
  expect(existsSync(checkout)).toBe(false);
  expect(head(root, "main")).toBe(source);
});

test("work that is not committed keeps the checkout, also beside ignored files, until the person decides", async () => {
  const { octave, root, checkout, discussionId } = await prepared({ afterStep: (step) => { if (step === "settled") write(checkout, { "price.txt": "12\n", ".env": "secret\n" }); } });
  expect(await merge(octave, discussionId, { removesCheckout: true })).toMatchObject({ status: "merged" });
  await cleaned(octave, discussionId);
  expect(octave.found(discussionId).completion!.cleanup).toMatchObject({ state: "pending", issue: { code: "tracked-edits" } });
  expect(readFileSync(join(checkout, "price.txt"), "utf8")).toBe("12\n");
  expect(readFileSync(join(checkout, ".env"), "utf8")).toBe("secret\n");
  const merged = head(root, "main");
  expect(await octave.complete({ type: "completion.keep", discussionId })).toEqual({ status: "accepted" });
  expect(octave.found(discussionId).completion!.cleanup.state).toBe("kept");
  git(checkout, "restore", "price.txt");
  expect(await octave.complete({ type: "completion.clean-up", discussionId })).toEqual({ status: "accepted" });
  await cleaned(octave, discussionId);
  expect(octave.found(discussionId).completion!.cleanup.state).toBe("removed");
  expect(existsSync(checkout)).toBe(false);
  expect(head(root, "main")).toBe(merged);
});

test("a program, new edits and new commits each stop the cleanup, and trying again never merges again", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  write(checkout, { ".env": "secret\n" });
  const terminal = spawn("/bin/sleep", ["60"], { cwd: checkout, stdio: "ignore" });
  await new Promise((done) => terminal.once("spawn", done));
  const issue = () => octave.found(discussionId).completion!.cleanup.issue?.code;
  const retry = async () => {
    await octave.complete({ type: "completion.clean-up", discussionId });
    await cleaned(octave, discussionId);
  };
  try {
    await merge(octave, discussionId, { removesCheckout: true });
    await cleaned(octave, discussionId);
    expect(issue()).toBe("process-inside");
  } finally {
    terminal.kill();
  }
  await new Promise((done) => (terminal.exitCode !== null || terminal.signalCode !== null ? done(null) : terminal.once("exit", done)));
  const merged = head(root, "main");
  write(checkout, { "late.txt": "1\n" });
  await retry();
  expect(issue()).toBe("untracked-files");
  const late = commitAndHead(checkout, {});
  await retry();
  expect(issue()).toBe("branch-advanced");
  git(checkout, "reset", "--quiet", "--hard", merged);
  git(root, "reset", "--quiet", "--hard", `${merged}~1`);
  await retry();
  expect(issue()).toBe("not-integrated");
  git(root, "reset", "--quiet", "--hard", merged);
  await retry();
  expect(octave.found(discussionId).completion!.cleanup.state).toBe("removed");
  expect(head(root, "main")).toBe(merged);
  expect(git(root, "cat-file", "-t", late).trim()).toBe("commit");
});

test.each(["recorded", "moved", "settled"] as const)("killed after “%s”, the next start finds out what happened and does not merge again", async (killAt) => {
  const { octave, root, checkout, discussionId, source, start } = await prepared();
  const target = commitAndHead(root, { "other.txt": "1\n" });
  const { token } = await octave.preview(discussionId);
  await close(octave);
  const command = { type: "completion.merge", discussionId, operationId: "killed", token: token!, removesCheckout: true } as const;
  expect(await mergeAndDie({ folder, killAt, command })).toBe("SIGKILL");
  const after = head(root, "main");
  expect(after === target).toBe(killAt === "recorded");

  const again = open();
  await eventually(() => again.found(discussionId).completion?.status !== "merging", "the look at Git");
  if (killAt === "recorded") {
    expect(again.found(discussionId).completion).toBeNull();
    expect(existsSync(checkout)).toBe(true);
    // The old click cannot come back.
    expect(await again.complete(command)).toEqual({ status: "rejected", reason: "not-merged" });
    expect(await merge(again, discussionId)).toMatchObject({ status: "merged" });
  } else {
    await cleaned(again, discussionId);
    expect(again.found(discussionId).completion).toMatchObject({ status: "merged", result: after, cleanup: { state: "removed" } });
    expect(await again.complete(command)).toEqual({ status: "merged", duplicate: true });
    expect(head(root, "main")).toBe(after);
  }
  // Also when Octave was gone before it could write it down.
  await eventually(() => known(again, discussionId).includes(`it is merged into main. Git shows commit ${source.slice(0, 7)} there.`), "the evidence");
  expect(parentsOf(root, "main")).toEqual([target, source]);
  expect(git(root, "rev-list", "--count", "--merges", `${start}..main`).trim()).toBe("1");
  expect(git(root, "status", "--porcelain")).toBe("");
});

test("an outcome that Git cannot explain waits for the person", async () => {
  const { octave, root, discussionId } = await prepared();
  const { token } = await octave.preview(discussionId);
  await close(octave);
  await mergeAndDie({ folder, killAt: "recorded", command: { type: "completion.merge", discussionId, operationId: "killed", token: token!, removesCheckout: false } });
  // As if Git had been stopped while it wrote the files.
  writeFileSync(join(root, "price.txt"), "11\n");
  const again = open();
  await eventually(() => again.found(discussionId).completion?.status === "uncertain", "the look at Git");
  expect(again.found(discussionId).completion!.issue!.code).toBe("files-uncertain");
  expect(await merge(again, discussionId, { token: "any" })).toEqual({ status: "rejected", reason: "already-started" });
  const moved = commitAndHead(root, { "price.txt": "10\n", "other.txt": "1\n" });
  await again.complete({ type: "completion.check", discussionId });
  expect(again.found(discussionId).completion!.issue!.code).toBe("target-moved");
  await again.complete({ type: "completion.discard", discussionId });
  expect(again.found(discussionId).completion).toBeNull();
  expect(head(root, "main")).toBe(moved);
  expect(await merge(again, discussionId)).toMatchObject({ status: "merged" });
});
