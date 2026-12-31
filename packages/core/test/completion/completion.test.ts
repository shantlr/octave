import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { completionMigration } from "../../src/completion/migration.ts";
import { migrations } from "../../src/migrations.ts";
import { Store } from "../../src/store.ts";
import { createRepository, git } from "../support/repository.ts";
import { addRepository, commit, commitAndHead, eventually, head, launch, projectId, stateOf } from "./fixture.ts";
import { blockOf, close, folder, known, merge, open, parentsOf, prepared } from "./setup.ts";

test("a clean fast-forward moves the branch, the index and the files of the person together", async () => {
  const { octave, root, discussionId, source, start } = await prepared();
  const before = stateOf(root);
  const preview = await octave.preview(discussionId);
  expect(preview).toMatchObject({ blocked: null, source, target: { ref: "refs/heads/main", commit: start, isSuggested: false }, result: { kind: "fast-forward", commits: 1, files: 1, advanced: 0 } });
  // Looking changes nothing.
  expect(stateOf(root)).toEqual(before);

  expect(await merge(octave, discussionId, { token: preview.token! })).toEqual({ status: "merged", duplicate: false });
  expect(head(root, "main")).toBe(source);
  expect(stateOf(root)).toMatchObject({ current: "refs/heads/main\n", status: "", stash: "", worktrees: expect.stringContaining(`HEAD ${source}`) });
  expect(readFileSync(join(root, "price.txt"), "utf8")).toBe("11\n");
  expect(octave.found(discussionId).completion).toMatchObject({ status: "merged", result: source, target: start, mergedAt: expect.any(String), cleanup: { state: "none", issue: null } });
});

test("two other commits stay, and the merge has both parents and the files that were shown", async () => {
  const { octave, root, discussionId, source } = await prepared();
  commit(root, { "other.txt": "one\n" });
  const target = commitAndHead(root, { "third.txt": "two\n" });
  const preview = await octave.preview(discussionId);
  expect(preview.result).toEqual({ kind: "merge", commits: 1, files: 1, advanced: 2 });
  const files = await octave.complete({ type: "completion.files", discussionId });
  expect(files).toMatchObject({ status: "loaded", changes: { head: source, base: { name: "main", commit: target }, files: [{ path: "price.txt", status: "changed" }] } });
  expect(await octave.complete({ type: "completion.file", discussionId, path: "price.txt" })).toMatchObject({ status: "loaded", file: { original: { text: "10\n" }, current: { text: "11\n" } } });
  const tree = git(root, "merge-tree", "--write-tree", target, source).trim();

  expect(await merge(octave, discussionId, { token: preview.token! })).toMatchObject({ status: "merged" });
  expect(parentsOf(root, "main")).toEqual([target, source]);
  expect(head(root, "main^{tree}")).toBe(tree);
  expect(git(root, "log", "-1", "--format=%an <%ae> %cn: %s")).toMatch(/^Person <person@example.com> Person: Merge branch 'octave\/.+' into main\n$/);
  expect(git(root, "status", "--porcelain")).toBe("");
  // The branch of the implementation is not rewritten.
  expect(head(root, octave.found(discussionId).branch!)).toBe(source);
});

test("a branch that nobody has checked out moves alone, and develop is a destination like any other", async () => {
  const root = createRepository(join(folder, "app"), { "price.txt": "10\n" });
  git(root, "branch", "develop");
  const other = createRepository(join(folder, "other"), { "price.txt": "1\n" });
  const octave = open();
  const [app, second] = await addRepository(octave, root, other);
  await octave.complete({ type: "delivery.save", repositoryId: app!, delivery: { mode: "local", targetRef: "refs/heads/develop", removesCheckout: true, method: "merge" } });
  await octave.complete({ type: "delivery.save", repositoryId: second!, delivery: { mode: "manual", targetRef: null, removesCheckout: false, method: "merge" } });
  expect(octave.workspace().repositories.map(({ delivery }) => delivery?.mode)).toEqual(["local", "manual"]);
  expect(await octave.complete({ type: "delivery.save", repositoryId: app!, delivery: { mode: "local", targetRef: "refs/heads/nowhere", removesCheckout: true, method: "merge" } })).toEqual({ status: "rejected", reason: "unknown-branch" });

  const { discussionId, checkout } = await launch(octave, app!, { baseRef: "refs/heads/develop", targetRef: "refs/heads/develop" });
  const source = commitAndHead(checkout, { "price.txt": "11\n" });
  const before = stateOf(root);
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
  expect(head(root, "develop")).toBe(source);
  expect({ ...stateOf(root), refs: "" }).toEqual({ ...before, refs: "" });
  expect(head(root, "main")).not.toBe(source);

  const manual = await launch(octave, second!);
  commit(manual.checkout, { "price.txt": "2\n" });
  expect(await octave.preview(manual.discussionId)).toMatchObject({ token: null, blocked: { code: "manual" }, result: { commits: 1 } });
  expect(await merge(octave, manual.discussionId, { token: "guess" })).toEqual({ status: "rejected", reason: "stale" });
});

test("the first merge needs a choice, and later settings do not move the destination of started work", async () => {
  const { octave, root, repositoryId, discussionId } = await prepared({ delivery: null });
  git(root, "branch", "develop");
  expect(await blockOf(octave, discussionId)).toBe("undecided");
  await octave.complete({ type: "delivery.save", repositoryId, delivery: { mode: null, targetRef: "refs/heads/develop", removesCheckout: true, method: "merge" } });
  await octave.complete({ type: "completion.choose-mode", discussionId, mode: "local" });
  expect(octave.workspace().repositories[0]!.delivery).toEqual({ mode: "local", targetRef: "refs/heads/develop", removesCheckout: true, method: "merge" });
  const first = await octave.preview(discussionId);
  expect(first).toMatchObject({ blocked: null, target: { ref: "refs/heads/main" } });
  // Another destination needs another look.
  expect(await octave.complete({ type: "completion.choose-target", discussionId, targetRef: "refs/heads/develop" })).toEqual({ status: "accepted" });
  expect(await merge(octave, discussionId, { token: first.token! })).toEqual({ status: "rejected", reason: "stale" });
  expect(await octave.complete({ type: "completion.choose-target", discussionId, targetRef: `refs/heads/${octave.found(discussionId).branch}` })).toEqual({ status: "rejected", reason: "unknown-branch" });
  expect(octave.found(discussionId)).toMatchObject({ baseRef: "refs/heads/main", targetRef: "refs/heads/develop" });
});

test("refuses an approval when either side changed after the look", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  const first = await octave.preview(discussionId);
  commit(checkout, { "price.txt": "12\n" });
  const second = await octave.preview(discussionId);
  const before = stateOf(root);
  expect(await merge(octave, discussionId, { token: first.token! })).toEqual({ status: "rejected", reason: "stale" });
  expect(stateOf(root)).toEqual(before);
  const target = commitAndHead(root, { "other.txt": "1\n" });
  expect(await merge(octave, discussionId, { token: second.token! })).toEqual({ status: "rejected", reason: "stale" });
  expect(head(root, "main")).toBe(target);
  expect(octave.found(discussionId).completion).toBeNull();
});

test("the worktree goes after a merge unless the settings say otherwise", async () => {
  const { octave, repositoryId, discussionId } = await prepared({ delivery: null });
  const delivery = () => octave.workspace().repositories[0]!.delivery;
  await octave.complete({ type: "completion.choose-mode", discussionId, mode: "local" });
  // A new repository starts with a squash.
  expect(delivery()).toEqual({ mode: "local", targetRef: null, removesCheckout: true, method: "squash" });
  await octave.complete({ type: "delivery.save", repositoryId, delivery: { mode: null, targetRef: null, removesCheckout: false, method: "merge" } });
  await octave.complete({ type: "completion.choose-mode", discussionId, mode: "local" });
  expect(delivery()).toEqual({ mode: "local", targetRef: null, removesCheckout: false, method: "merge" });
});

test("a double click merges once, and so do two clicks with different IDs", async () => {
  const { octave, root, discussionId, start } = await prepared();
  commit(root, { "other.txt": "1\n" });
  const token = (await octave.preview(discussionId)).token!;
  const command = { type: "completion.merge", discussionId, operationId: "same", token, removesCheckout: false } as const;
  const answers = await Promise.all([octave.complete(command), octave.complete(command), octave.complete({ ...command, operationId: "other" })]);
  expect(answers).toEqual([{ status: "merged", duplicate: false }, { status: "merged", duplicate: true }, { status: "rejected", reason: "already-started" }]);
  expect(await octave.complete(command)).toEqual({ status: "merged", duplicate: true });
  expect(git(root, "rev-list", "--count", "--merges", `${start}..main`).trim()).toBe("1");
});

test("the memory knows a merge right away, also of a commit that no look has seen, and into another branch", async () => {
  const { octave, root, discussionId, source } = await prepared();
  git(root, "branch", "develop");
  expect(await octave.complete({ type: "completion.choose-target", discussionId, targetRef: "refs/heads/develop" })).toEqual({ status: "accepted" });
  expect((await octave.preview(discussionId)).target).toMatchObject({ ref: "refs/heads/develop" });
  expect(known(octave, discussionId)).not.toContain("merged");
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
  await eventually(() => known(octave, discussionId).includes(`it is merged into develop. Git shows commit ${source.slice(0, 7)} there.`), "the evidence");
  git(root, "branch", "--force", "develop", "main");
  await octave.core.lookAtImplementations();
  expect(known(octave, discussionId)).toContain("develop does not have commit");
});

test("two implementations for one branch: the second one has to be looked at again", async () => {
  const { octave, root, repositoryId, discussionId } = await prepared();
  const other = await launch(octave, repositoryId);
  const second = commitAndHead(other.checkout, { "other.txt": "1\n" });
  const [one, two] = [(await octave.preview(discussionId)).token!, (await octave.preview(other.discussionId)).token!];
  const answers = await Promise.all([merge(octave, discussionId, { token: one }), merge(octave, other.discussionId, { token: two })]);
  expect(answers.map(({ status }) => status).sort()).toEqual(["merged", "rejected"]);
  expect(answers).toContainEqual({ status: "rejected", reason: "stale" });
  for (const id of [discussionId, other.discussionId]) if (!octave.found(id).completion) expect(await merge(octave, id)).toMatchObject({ status: "merged" });
  expect(git(root, "merge-base", "--is-ancestor", second, "main")).toBe("");
  expect(git(root, "status", "--porcelain")).toBe("");
});

test("hooks, a squash setting and an automatic stash of the person stay out of it", async () => {
  const { octave, root, discussionId, source } = await prepared();
  for (const hook of ["post-merge", "reference-transaction", "pre-merge-commit", "post-checkout"]) writeFileSync(join(root, ".git/hooks", hook), `#!/bin/sh\ntouch "${join(folder, "hook-ran")}"\n`, { mode: 0o755 });
  git(root, "config", "branch.main.mergeOptions", "--squash");
  git(root, "config", "merge.autoStash", "true");
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
  expect(head(root, "main")).toBe(source);
  expect(git(root, "status", "--porcelain")).toBe("");
  expect(existsSync(join(folder, "hook-ran"))).toBe(false);
});

test("an implementation from before the upgrade suggests where it started, and keeps its base", async () => {
  const { octave, root, discussionId, start } = await prepared();
  await close(octave);
  const path = join(folder, "octave.db");
  const database = new DatabaseSync(path);
  const at = migrations.indexOf(completionMigration);
  // Whatever came after it goes as well, newest first.
  database.exec("DROP TABLE question_pane_sizes;");
  database.exec("DROP TABLE answered_questions; DROP TABLE design_reviews; DROP TABLE studio_maps; ALTER TABLE design_revisions DROP COLUMN named; ALTER TABLE design_revisions DROP COLUMN about;");
  database.exec("DROP TABLE file_pane_widths;");
  database.exec("DROP TABLE remote_tool_results; DROP TABLE brainstorm_sync;");
  database.exec("DROP TABLE remote_setup; DROP TABLE discussion_sources; DROP TABLE discussion_launches; DROP TABLE discussion_runners; DROP TABLE runner_machines; DROP TABLE runner_preferences;");
  database.exec("ALTER TABLE agent_sessions DROP COLUMN inventory;");
  database.exec("ALTER TABLE implementations DROP COLUMN experiment;");
  database.exec("ALTER TABLE projects DROP COLUMN setup_command;");
  database.exec("ALTER TABLE entries DROP COLUMN role; ALTER TABLE entries RENAME COLUMN transport_role TO role;");
  database.exec("DROP TABLE squash_message_requests; DROP TABLE squash_messages;");
  database.exec("ALTER TABLE design_revisions DROP COLUMN person_choice; ALTER TABLE design_revisions DROP COLUMN is_set_aside;");
  database.exec("DROP TABLE design_commits; ALTER TABLE design_revisions DROP COLUMN tweaks;");
  database.exec("DROP TABLE phone_sizes;");
  database.exec("DROP TABLE project_cleanup_timing; DROP TABLE cleanup_timing;");
  database.exec("DROP TABLE commit_settings;");
  database.exec("ALTER TABLE discussions DROP COLUMN question_notes; ALTER TABLE discussions DROP COLUMN focus;");
  database.exec("DROP TABLE disabled_agents;");
  database.exec("DROP TABLE run_activity; ALTER TABLE runs DROP COLUMN activity_count;");
  database.exec("ALTER TABLE runs DROP COLUMN outage; ALTER TABLE runs DROP COLUMN pause; ALTER TABLE runs DROP COLUMN account_problem; ALTER TABLE runs DROP COLUMN undelivered; ALTER TABLE runs DROP COLUMN runner_setup; ALTER TABLE steers DROP COLUMN undelivered;");
  database.exec("DROP TABLE brief_pages; ALTER TABLE design_revisions DROP COLUMN flows; ALTER TABLE design_approvals DROP COLUMN ended;");
  database.exec("ALTER TABLE design_directions DROP COLUMN screen; ALTER TABLE design_directions DROP COLUMN orders; ALTER TABLE design_directions DROP COLUMN trial; ALTER TABLE design_directions DROP COLUMN membership;");
  database.exec("DROP TABLE prompt_drafts;");
  database.exec("ALTER TABLE discussions DROP COLUMN note;");
  database.exec("ALTER TABLE runs DROP COLUMN quick_replies;");
  database.exec("DROP TABLE brief_updates; ALTER TABLE briefs DROP COLUMN file_digest;");
  database.exec("DROP TRIGGER knowledge_dated; DROP TABLE knowledge_dates; DROP TRIGGER permission_started; DROP TRIGGER permission_changed; DROP TABLE run_events; ALTER TABLE runs DROP COLUMN recorded; ALTER TABLE runs DROP COLUMN context_prefix;");
  database.exec("DROP TABLE feature_branches; DROP TABLE cleanup_dropped;");
  database.exec("DROP TABLE viewed_turn_files; DROP TABLE implementation_turns;");
  database.exec("DROP TABLE pinned_models; DROP TABLE reply_designs; DROP TABLE design_comments;");
  database.exec("DROP TABLE transcript_images; DROP TABLE discussion_archives;");
  database.exec("DROP TRIGGER index_message; DROP TRIGGER forget_message; DROP TRIGGER reindex_message; DROP TABLE session_text;");
  database.exec("ALTER TABLE implementations DROP COLUMN mockup_exported; ALTER TABLE brief_revisions DROP COLUMN mockup_html;");
  database.exec("ALTER TABLE discussions DROP COLUMN agent_title;");
  database.exec("ALTER TABLE projects DROP COLUMN sidebar_order;");
  database.exec("ALTER TABLE design_revisions DROP COLUMN studio_digest; ALTER TABLE design_revisions DROP COLUMN studio_path;");
  database.exec("ALTER TABLE brief_drafts DROP COLUMN research_incomplete; ALTER TABLE discussion_links DROP COLUMN research;");
  database.exec("DROP TABLE memory_withheld; DROP TABLE memory_older_decisions; DROP TABLE memory_settings; ALTER TABLE memory_tool_use DROP COLUMN started_at; ALTER TABLE memory_deliveries DROP COLUMN was_off;");
  database.exec(`ALTER TABLE runs DROP COLUMN background_checks; ALTER TABLE runs DROP COLUMN finished_ms; ALTER TABLE runs DROP COLUMN started_ms; ALTER TABLE projects DROP COLUMN auto_permissions; DROP TABLE memory_lifecycle_items; DROP TABLE memory_lifecycle_events; DROP TABLE implementation_completions; DROP TABLE repository_delivery; ALTER TABLE implementations DROP COLUMN target_ref; PRAGMA user_version = ${at}`);
  database.close();
  const store = new Store(path);
  expect(store.implementations.findByDiscussion(discussionId)).toMatchObject({ targetRef: null, base: start, baseRef: "refs/heads/main", completion: null });
  store.close();
  const again = open();
  await eventually(async () => (await blockOf(again, discussionId)) === "undecided", "the start");
  expect((await again.preview(discussionId)).target).toEqual({ ref: "refs/heads/main", commit: start, isSuggested: true });
  await again.complete({ type: "completion.choose-mode", discussionId, mode: "local" });
  expect(await merge(again, discussionId)).toMatchObject({ status: "merged" });
  expect(again.found(discussionId)).toMatchObject({ base: start, targetRef: "refs/heads/main" });
  expect(git(root, "status", "--porcelain")).toBe("");
  expect(projectId).toBeTruthy();
});

test("implementation branches are reserved within their Git repository, including linked worktrees", async () => {
  const { octave, root, branch, discussionId } = await prepared();
  const linked = join(folder, "linked");
  const other = createRepository(join(folder, "garden"), { "flowers.txt": "rose" });
  git(root, "worktree", "add", "--quiet", "-b", "garden-view", linked);
  git(other, "branch", branch);
  const [first, shared, separate] = await addRepository(octave, root, linked, other);
  const targetRef = "refs/heads/" + branch;
  const save = (repositoryId: string) => octave.complete({ type: "delivery.save", repositoryId, delivery: { mode: "local", targetRef, removesCheckout: false, method: "merge" } });
  for (const id of [first!, shared!]) expect(await save(id)).toEqual({ status: "rejected", reason: "unknown-branch" });
  expect(await save(separate!)).toEqual({ status: "accepted" });
  for (const repositoryId of [first!, shared!, separate!]) {
    const result = await octave.core.readImplementation({ type: "implementation.look", repositoryId });
    if (result.status !== "found") throw new Error(result.reason);
    expect(result.base.branches.find(({ ref }) => ref === targetRef)).toMatchObject({ canReceive: repositoryId === separate });
  }
  expect((await octave.preview(discussionId)).branches).not.toContain(targetRef);
  const second = await launch(octave, separate!);
  expect((await octave.preview(second.discussionId)).branches).toContain(targetRef);
  expect(await octave.complete({ type: "completion.choose-target", discussionId: second.discussionId, targetRef })).toEqual({ status: "accepted" });
});
