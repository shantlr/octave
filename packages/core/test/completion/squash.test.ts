import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { squashMigration } from "../../src/completion/migration.ts";
import { migrate, migrations } from "../../src/migrations.ts";
import { createRepository, git, write } from "../support/repository.ts";
import { addRepository, commit, commitAndHead, eventually, head, launch, mergeAndDie, stateOf } from "./fixture.ts";
import { cleaned, close, direct, folder, known, merge, open, parentsOf, prepared } from "./setup.ts";

const squash = { ...direct, method: "squash" } as const;
const message = "feat(price): raise the price\n\nBoth prices change together.";
const messageOf = (root: string, ref: string) => git(root, "log", "-1", "--format=%B", ref).trim();

test("several commits become one on top of the destination, although a fast-forward was possible", async () => {
  const { octave, root, checkout, discussionId, start } = await prepared({ delivery: squash });
  commit(checkout, { "other.txt": "1\n" });
  const source = commitAndHead(checkout, { "price.txt": "12\n" });
  const preview = await octave.preview(discussionId);
  expect(preview).toMatchObject({ method: "squash", blocked: null, result: { kind: "squash", commits: 3, files: 2, advanced: 0 } });
  expect(await merge(octave, discussionId, { token: preview.token!, message })).toEqual({ status: "merged", duplicate: false });
  expect(parentsOf(root, "main")).toEqual([start]);
  expect(messageOf(root, "main")).toBe(message);
  expect(git(root, "log", "-1", "--format=%an <%ae>").trim()).toBe("Person <person@example.com>");
  expect(head(root, "main^{tree}")).toBe(head(root, `${source}^{tree}`));
  expect(git(root, "status", "--porcelain")).toBe("");
  expect(octave.found(discussionId).completion).toMatchObject({ status: "merged", kind: "squash", source, target: start, result: head(root) });
});

test("later commits of the destination stay, and the files are those of a regular merge", async () => {
  const { octave, root, checkout, discussionId } = await prepared({ delivery: squash });
  commit(checkout, { "src/new.txt": "new\n" });
  const target = commitAndHead(root, { "other.txt": "theirs\n" });
  const expected = git(root, "merge-tree", "--write-tree", target, head(checkout)).trim();
  expect((await octave.preview(discussionId)).result).toEqual({ kind: "squash", commits: 2, files: 2, advanced: 1 });
  expect(await merge(octave, discussionId, { message })).toMatchObject({ status: "merged" });
  expect(parentsOf(root, "main")).toEqual([target]);
  expect(head(root, "main^{tree}")).toBe(expected);
  expect(git(root, "show", "main:other.txt")).toBe("theirs\n");
});

test("a conflict and a missing message change nothing", async () => {
  const { octave, root, checkout, discussionId } = await prepared({ delivery: squash });
  const state = stateOf(root);
  for (const words of [undefined, " \n "]) expect(await merge(octave, discussionId, words === undefined ? {} : { message: words })).toEqual({ status: "rejected", reason: "message-missing" });
  write(checkout, { "notes.txt": "mine\n" });
  const { commitToken } = (await octave.preview(discussionId)).uncommitted!;
  const before = head(checkout);
  expect(await merge(octave, discussionId, { token: commitToken! })).toEqual({ status: "rejected", reason: "message-missing" });
  expect(head(checkout)).toBe(before);
  expect(stateOf(root).files).toEqual(state.files);

  rmSync(join(checkout, "notes.txt"));
  const { token } = await octave.preview(discussionId);
  const target = commitAndHead(root, { "price.txt": "20\n" });
  expect((await octave.preview(discussionId)).blocked?.code).toBe("conflicts");
  expect(await merge(octave, discussionId, { token: token!, message })).toMatchObject({ status: "rejected", reason: "stale", conflict: {} });
  expect(head(root, "main")).toBe(target);
  expect(octave.found(discussionId).completion).toBeNull();
  // The agent can resolve it, and the squash goes on from there.
  git(checkout, "merge", "--quiet", "-X", "ours", "--no-edit", "main");
  expect(await merge(octave, discussionId, { message })).toMatchObject({ status: "merged" });
  expect(parentsOf(root, "main")).toEqual([target]);
  expect(git(root, "show", "main:price.txt")).toBe("11\n");
});

test("edits that are not committed go into the same one commit", async () => {
  const { octave, root, checkout, discussionId, start } = await prepared({ delivery: squash });
  write(checkout, { "notes.txt": "mine\n" });
  const { commitToken } = (await octave.preview(discussionId)).uncommitted!;
  expect(await merge(octave, discussionId, { token: commitToken!, message })).toMatchObject({ status: "merged" });
  expect(parentsOf(root, "main")).toEqual([start]);
  expect(messageOf(root, "main")).toBe(message);
  expect(git(root, "show", "main:notes.txt")).toBe("mine\n");
});

test("the squash commit is what counts for the cleanup and the memory, also without the original commits", async () => {
  const { octave, root, checkout, branch, discussionId, source } = await prepared({ delivery: squash });
  // A look before the merge knows the commits of the branch.
  await octave.core.lookAtImplementations();
  expect(await merge(octave, discussionId, { message, removesCheckout: true })).toMatchObject({ status: "merged" });
  await cleaned(octave, discussionId);
  expect(octave.found(discussionId).completion!.cleanup).toEqual({ state: "removed", issue: null });
  expect(existsSync(checkout)).toBe(false);
  const result = head(root, "main");
  const says = `it is merged into main. Git shows commit ${result.slice(0, 7)} there. This`;
  await eventually(() => known(octave, discussionId).includes(says), "the evidence");
  await octave.core.lookAtImplementations();
  expect(known(octave, discussionId)).toContain(says);

  git(root, "branch", "--quiet", "-D", branch);
  git(root, "reflog", "expire", "--expire=now", "--all");
  git(root, "gc", "--quiet", "--prune=now");
  expect(() => git(root, "cat-file", "-e", source)).toThrow();
  await octave.core.lookAtImplementations();
  expect(known(octave, discussionId)).toContain(says);
  expect(await octave.complete({ type: "completion.files", discussionId })).toMatchObject({ status: "loaded", changes: { files: [{ path: "price.txt" }] } });

  git(root, "revert", "--no-edit", "HEAD");
  await octave.core.lookAtImplementations();
  expect(known(octave, discussionId)).toContain("main does not have the change now.");
});

test("a squash that left the destination again keeps the worktree", async () => {
  const { octave, root, checkout, discussionId, start } = await prepared({ delivery: squash });
  expect(await merge(octave, discussionId, { message })).toMatchObject({ status: "merged" });
  git(root, "reset", "--quiet", "--hard", start);
  expect(await octave.complete({ type: "completion.clean-up", discussionId })).toEqual({ status: "accepted" });
  await cleaned(octave, discussionId);
  expect(octave.found(discussionId).completion!.cleanup).toMatchObject({ state: "pending", issue: { code: "not-integrated" } });
  expect(existsSync(checkout)).toBe(true);
});

test.each(["recorded", "moved"] as const)("the next start finds out about a squash that ended when it was %s", async (killAt) => {
  const { octave, root, discussionId, start } = await prepared({ delivery: squash });
  const { token } = await octave.preview(discussionId);
  await close(octave);
  expect(await mergeAndDie({ folder, killAt, command: { type: "completion.merge", discussionId, operationId: "killed", token: token!, removesCheckout: false, message } })).toBe("SIGKILL");
  const again = open();
  await eventually(() => again.found(discussionId).completion?.status !== "merging", "the start");
  if (killAt === "recorded") {
    expect(again.found(discussionId).completion).toBeNull();
    expect(head(root, "main")).toBe(start);
    expect(await merge(again, discussionId, { message })).toMatchObject({ status: "merged" });
  }
  expect(again.found(discussionId).completion).toMatchObject({ status: "merged", kind: "squash", result: head(root, "main") });
  expect(parentsOf(root, "main")).toEqual([start]);
});

test("each repository has a method of its own, a change of it needs a new look, and manual stays manual", async () => {
  const { octave, root, repositoryId, discussionId, source } = await prepared({ delivery: squash });
  const other = createRepository(join(folder, "other"), { "price.txt": "1\n" });
  const [, second] = await addRepository(octave, root, other);
  const { token } = await octave.preview(discussionId);
  await octave.complete({ type: "delivery.save", repositoryId, delivery: direct });
  await octave.complete({ type: "delivery.save", repositoryId: second!, delivery: { ...squash, mode: "manual" } });
  expect(await merge(octave, discussionId, { token: token!, message })).toEqual({ status: "rejected", reason: "stale" });
  const manual = await launch(octave, second!);
  commit(manual.checkout, { "price.txt": "2\n" });
  expect(await octave.preview(manual.discussionId)).toMatchObject({ token: null, blocked: { code: "manual" } });
  await close(octave);
  const again = open();
  expect(again.workspace().repositories.map(({ delivery }) => [delivery?.mode, delivery?.method])).toEqual([["local", "merge"], ["manual", "squash"]]);
  expect(await merge(again, discussionId)).toMatchObject({ status: "merged" });
  expect(head(root, "main")).toBe(source);
});

test("the upgrade keeps all commits in every known repository, and every merge on record", () => {
  const database = new DatabaseSync(":memory:");
  migrate(database, migrations.slice(0, migrations.indexOf(squashMigration)));
  database.exec(`
    PRAGMA foreign_keys = OFF;
    INSERT INTO project_repositories (id, project_id, path, position, removed_at) VALUES ('chosen', 'p', '/a', 0, NULL), ('open', 'p', '/b', 1, NULL), ('left', 'p', '/c', 2, '2026-01-01');
    INSERT INTO repository_delivery VALUES ('chosen', 'local', 'refs/heads/main', 0);
    INSERT INTO implementation_completions VALUES ('m', 'i', 'merge', 'source-ref', 'source', 'target-ref', 'target', 'result', 'tree', 'created', 'merged', 'issue', 'merged-at', 'kept', 'cleanup-issue', 'ignored');
  `);
  const merges = () => database.prepare("SELECT * FROM implementation_completions").all();
  const old = merges();
  database.exec(squashMigration);
  expect(database.prepare("SELECT * FROM repository_delivery ORDER BY repository_id").all().map((row) => ({ ...row }))).toEqual([
    { repository_id: "chosen", mode: "local", target_ref: "refs/heads/main", removes_checkout: 0, method: "merge" },
    { repository_id: "left", mode: null, target_ref: null, removes_checkout: 1, method: "merge" },
    { repository_id: "open", mode: null, target_ref: null, removes_checkout: 1, method: "merge" },
  ]);
  expect(merges()).toEqual(old);
  expect(() => database.exec("UPDATE implementation_completions SET result = 'x'")).toThrow("What was approved never changes");
  expect(() => database.exec("INSERT INTO implementation_completions SELECT 'n', implementation_id, 'squash', source_ref, source, target_ref, target, result, tree, created_at, status, issue, merged_at, cleanup, cleanup_issue, ignored_version FROM implementation_completions")).toThrow("UNIQUE");
  database.close();
});
