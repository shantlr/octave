import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { git, write } from "../support/repository.ts";
import { commit, commitAndHead, eventually, head } from "./fixture.ts";
import { blockOf, merge, parentsOf, prepared } from "./setup.ts";

test("an explicitly empty email is preserved on both the edits and the merge commit", async () => {
  const { octave, root, checkout, discussionId, branch } = await prepared({ change: null });
  commit(root, { "other.txt": "one\n" });
  git(root, "config", "user.email", "");
  write(checkout, { "price.txt": "12\n" });
  const token = (await octave.preview(discussionId)).uncommitted!.commitToken!;
  expect(token).toBeTruthy();
  expect(await merge(octave, discussionId, { token })).toMatchObject({ status: "merged" });
  expect(head(root, "HEAD^2")).toBe(head(root, branch));
  for (const ref of [branch, "HEAD"]) {
    expect(git(root, "log", "-1", "--format=%an <%ae> %cn <%ce>", ref).trim()).toBe("Person <> Person <>");
  }
});

test("commit and merge requires current consent and includes worktree contents without ignored files", async () => {
  const { octave, root, checkout, discussionId, start, branch } = await prepared({ change: null });
  write(checkout, { "price.txt": "12\n", "new file.txt": "first\n", ".env": "local\n" });
  git(checkout, "add", "price.txt");
  write(checkout, { "price.txt": "13\n" });
  rmSync(join(checkout, "src/keep.txt"));
  const preview = await octave.preview(discussionId);
  expect(preview.token).toBeNull();
  const token = preview.uncommitted!.commitToken!;
  expect(token).toBeTruthy();
  write(checkout, { "new file.txt": "other\n" });
  expect(await merge(octave, discussionId, { token })).toMatchObject({ reason: "stale" });
  expect(head(root, branch)).toBe(start);
  expect(git(checkout, "show", ":price.txt")).toBe("12\n");
  const fresh = (await octave.preview(discussionId)).uncommitted!.commitToken!;
  expect(await merge(octave, discussionId, { token: fresh })).toMatchObject({ status: "merged" });
  expect(head(root)).toBe(head(root, branch));
  expect(parentsOf(root, branch)).toEqual([start]);
  expect(git(root, "show", "HEAD:price.txt")).toBe("13\n");
  expect(git(root, "show", "HEAD:new file.txt")).toBe("other\n");
  expect(existsSync(join(root, "src/keep.txt"))).toBe(false);
  expect(existsSync(join(root, ".env"))).toBe(false);
  expect(git(checkout, "status", "--short")).toBe("");
});

test("commit and merge respects a staged removal even when the ignored local file still exists", async () => {
  const { octave, root, checkout, discussionId } = await prepared({ change: null });
  git(checkout, "rm", "--cached", "price.txt");
  write(checkout, { ".gitignore": "price.txt\n", "price.txt": "local only\n" });
  const preview = await octave.preview(discussionId);
  const token = preview.uncommitted!.commitToken!;
  expect(await merge(octave, discussionId, { token })).toMatchObject({ status: "merged" });
  expect(git(root, "ls-tree", "HEAD", "price.txt")).toBe("");
  expect(readFileSync(join(checkout, "price.txt"), "utf8")).toBe("local only\n");
  expect(git(checkout, "status", "--short")).toBe("");
});

test("commit and merge protects a staged edit undone in the working copy", async () => {
  const { octave, root, checkout, discussionId, start } = await prepared({ change: null });
  write(checkout, { "price.txt": "staged only\n", "other.txt": "another edit\n" });
  git(checkout, "add", "price.txt");
  const token = (await octave.preview(discussionId)).uncommitted!.commitToken!;
  write(checkout, { "price.txt": "10\n" });
  expect(await octave.preview(discussionId)).toMatchObject({
    blocked: { code: "staged-only", files: ["price.txt"] },
    uncommitted: { commitToken: null },
  });
  expect(await merge(octave, discussionId, { token })).toMatchObject({ reason: "stale" });
  expect(git(checkout, "show", ":price.txt")).toBe("staged only\n");
  expect(head(checkout)).toBe(start);
  expect(head(root)).toBe(start);
});

test("an uncommitted resolution can clear a conflict between existing commits", async () => {
  const { octave, root, checkout, discussionId, branch } = await prepared();
  const target = commitAndHead(root, { "price.txt": "20\n" });
  expect(await blockOf(octave, discussionId)).toBe("conflicts");
  write(checkout, { "price.txt": "20\n", "other.txt": "keep this too\n" });
  const token = (await octave.preview(discussionId)).uncommitted!.commitToken!;
  expect(token).toBeTruthy();
  expect(await merge(octave, discussionId, { token })).toMatchObject({ status: "merged" });
  expect(parentsOf(root, "main")).toEqual([target, head(root, branch)]);
  expect(git(root, "show", "HEAD:price.txt")).toBe("20\n");
  expect(git(root, "show", "HEAD:other.txt")).toBe("keep this too\n");
});

test("a conflict after committing keeps the new commit and leaves the destination alone", async () => {
  const { octave, root, checkout, discussionId, branch } = await prepared({ change: null });
  const target = commitAndHead(root, { "price.txt": "20\n" });
  write(checkout, { "price.txt": "21\n" });
  const token = (await octave.preview(discussionId)).uncommitted!.commitToken!;
  expect(await merge(octave, discussionId, { token })).toMatchObject({ reason: "not-merged", conflict: { ref: "refs/heads/main", version: expect.any(String) } });
  expect(head(root)).toBe(target);
  expect(git(root, "show", `${branch}:price.txt`)).toBe("21\n");
  expect(await blockOf(octave, discussionId)).toBe("conflicts");
});

test("asks the agent to commit exactly the files that were shown", async () => {
  const { octave, checkout, discussionId, branch } = await prepared();
  write(checkout, { "a b.txt": "1\n", "price.txt": "12\n" });
  const { version } = (await octave.preview(discussionId)).uncommitted!;
  write(checkout, { "late.txt": "1\n" });
  const ask = (submissionId: string, shown: string) => octave.complete({ type: "completion.ask-commit", discussionId, submissionId, version: shown });
  expect(await ask("commit-1", version)).toEqual({ status: "rejected", reason: "stale" });
  rmSync(join(checkout, "late.txt"));
  expect(await ask("commit-1", version)).toMatchObject({ status: "accepted", duplicate: false });
  expect(await ask("commit-1", version)).toMatchObject({ status: "accepted", duplicate: true });
  await eventually(() => octave.agent.runs.length === 2, "the agent");
  const { prompt } = octave.agent.runs.at(-1)!;
  expect(prompt).toContain(`Commit the listed changes on ${branch} with a clear message. Skip generated artifacts. Don’t modify files or push.\n\n- "price.txt"\n- "a b.txt"`);
  expect(prompt).not.toContain("late.txt");
  // Nothing was staged by Octave.
  expect(git(checkout, "diff", "--cached", "--name-only")).toBe("");
});
