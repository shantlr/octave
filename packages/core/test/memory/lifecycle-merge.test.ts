import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { fingerprint, git, write } from "../support/repository.ts";
import { commit, createShop, kinds, openCopy, start, stop, until, worked } from "./lifecycle-setup.ts";

test("an agent that says it is merged proves nothing, and Git does", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  expect(octave.status("Whole").text).toContain("it has commits that main does not have, so Octave knows of no merge.");
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead"]);

  // Until then, Git still gets the files of the turn.
  await until(() => expect(octave.workspace().turns.map(({ state }) => state)).toEqual(["finished"]));
  const files = fingerprint(root);
  await octave.look();
  expect(fingerprint(root)).toEqual(files);

  git(root, "merge", "--quiet", "--no-ff", "--no-edit", work.branch);
  await octave.look();
  expect(octave.status("Whole").text).toContain(`it is merged into main. Git shows commit ${work.tip.slice(0, 7)} there.`);
  expect(octave.core.knowledge.source("other", octave.status("Whole"))!.excerpt).toMatch(/Launched from main[\s\S]*Git: \w{7} is not in main at \w{7}\n.*Git: \w{7} is in main at/);

  // Looking again writes nothing down twice.
  const { revision } = octave.status("Whole");
  commit(root, { "other.txt": "other\n" });
  await octave.look();
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged"]);
  expect(octave.status("Whole").revision).toBe(revision);
});

test("a branch without work of its own never counts as merged", async () => {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  const work = await octave.launch(root, repositoryId, "Whole prices");
  work.run.say("Merged!");
  work.run.finish();
  await octave.look();
  commit(root, { "other.txt": "other\n" });
  git(work.checkout, "merge", "--quiet", "--ff-only", "main");
  await octave.look();
  expect(octave.status("Whole").text).toContain("nothing of it is known to be in main");
  expect(kinds(work.id)).toEqual(["launched", "started"]);
});

test("commits that were thrown away, and the same change in another commit, are no merge", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  commit(root, { "other.txt": "other\n" });
  git(root, "cherry-pick", work.tip);
  await octave.look();
  expect(octave.status("Whole").text).toContain("Octave knows of no merge");
  git(work.checkout, "reset", "--quiet", "--hard", "main");
  await octave.look();
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "level"]);
  expect(octave.status("Whole").text).toContain("nothing of it is known to be in main");
});

test("reverted, brought back, and thrown out of the branch: each keeps its own record", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const before = git(root, "rev-parse", "main").trim();
  git(root, "merge", "--quiet", "--no-ff", "--no-edit", work.branch);
  await octave.look();
  git(root, "revert", "--no-edit", "-m1", "HEAD");
  const revert = git(root, "rev-parse", "HEAD").trim();
  await octave.look();
  expect(octave.status("Whole")).toMatchObject({ state: "active", text: expect.stringContaining(`and reverted later by ${revert.slice(0, 7)}. main does not have the change now.`) });
  git(root, "revert", "--no-edit", "HEAD");
  await octave.look();
  expect(octave.status("Whole").text).toContain("it is merged into main.");
  git(root, "reset", "--quiet", "--hard", before);
  await octave.look();
  expect(octave.status("Whole").text).toContain(`but main does not have commit ${work.tip.slice(0, 7)} any more.`);
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged", "reverted", "restored", "lost"]);

  // Every earlier state is still there, and nobody can change one.
  const database = openCopy();
  expect(database.prepare("SELECT count(*) AS count FROM memory_revisions WHERE item_id = ?").get(octave.status("Whole").id)).toEqual({ count: 7 });
  expect(() => database.exec("UPDATE memory_lifecycle_events SET kind = 'merged'")).toThrow("Evidence never changes");
  expect(() => database.exec("DELETE FROM memory_lifecycle_events")).toThrow("Evidence is never deleted");
  database.close();
});

test("a merge and its revert between two looks are both seen, and newer commits stay apart", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  git(root, "merge", "--quiet", "--ff-only", work.branch);
  git(root, "revert", "--no-edit", "HEAD");
  commit(work.checkout, { "more.txt": "more\n" });
  await octave.look();
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged", "reverted", "ahead"]);
  expect(octave.status("Whole").text).toContain("main does not have the change now. Newer commits of it are not in main.");
});

test("whoever merges only says what to look for, and the same claim can come twice", async () => {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  const work = await octave.launch(root, repositoryId, "Whole prices");
  work.run.finish();
  await octave.look();
  // Committed and merged so quickly that no look came in between.
  const target = git(root, "rev-parse", "main").trim();
  const source = commit(work.checkout, { "price.txt": "2\n" });
  const claim = { implementationId: work.id, source, targetRef: "refs/heads/release", target };
  await octave.core.confirmMerge(claim);
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead"]);
  git(root, "branch", "release", source);
  await octave.core.confirmMerge(claim);
  await octave.core.confirmMerge(claim);
  expect(octave.status("Whole").text).toContain("it is merged into release.");
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged"]);
  const before = kinds(work.id);
  await octave.core.confirmMerge({ ...claim, source: "1".repeat(40) });
  await octave.core.confirmMerge({ ...claim, implementationId: "nothing" });
  expect(kinds(work.id)).toEqual(before);
});

test("a restart keeps the evidence and catches up, also when the branch is gone and the repository was merged meanwhile", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  await stop(octave.core);
  git(root, "merge", "--quiet", "--no-ff", "--no-edit", work.branch);
  git(root, "worktree", "remove", "--force", work.checkout);
  git(root, "branch", "--quiet", "-D", work.branch);
  const again = start();
  await until(() => expect(again.status("Whole").text).toContain("it is merged into main."));
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged"]);
});

test("a history that ends early proves no loss", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  git(root, "merge", "--quiet", "--ff-only", work.branch);
  await octave.look();
  const base = git(root, "rev-parse", "main~1");
  commit(root, { "other.txt": "other\n" });
  write(root, { ".git/shallow": git(root, "rev-parse", "main") });
  await octave.look();
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged"]);

  // With its whole history again it does, although no branch has moved since the last look.
  write(root, { ".git/shallow": base });
  git(root, "reset", "--quiet", "--hard", base.trim());
  await octave.look();
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged"]);
  rmSync(join(root, ".git/shallow"));
  await octave.look();
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged", "lost"]);
});
