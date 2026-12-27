import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { git, write } from "../support/repository.ts";
import { commit, createShop, kinds, merge, start, worked } from "./lifecycle-setup.ts";

const undoLast = (root: string) => git(root, "reset", "--quiet", "--hard", "HEAD~1");

test("a branch that followed the destination after its merge has not done the work of others", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const foreign = commit(root, { "other.txt": "other\n" });
  merge(root, work.branch);
  const mergeCommit = git(root, "rev-parse", "main").trim();
  git(work.checkout, "merge", "--quiet", "--ff-only", "main");
  await octave.look();
  expect(octave.status("Whole").text).toContain(`it is merged into main. Git shows commit ${work.tip.slice(0, 7)} there.`);
  git(root, "revert", "--no-edit", foreign);
  await octave.look();
  expect(octave.status("Whole").text).toContain("it is merged into main.");
  git(root, "revert", "--no-edit", "-m1", mergeCommit);
  await octave.look();
  expect(octave.status("Whole").text).toContain("main does not have the change now.");
});

test("each destination has an outcome of its own", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const target = git(root, "rev-parse", "main").trim();
  git(root, "switch", "--quiet", "--create", "develop");
  merge(root, work.branch);
  await octave.core.confirmMerge({ implementationId: work.id, source: work.tip, targetRef: "refs/heads/develop", target });
  expect(octave.status("Whole").text).toContain("it is merged into develop.");
  expect(octave.status("Whole").text).toContain("main does not have its commits.");

  // Nobody reports this one.
  git(root, "switch", "--quiet", "main");
  merge(root, work.branch);
  await octave.look();
  expect(octave.status("Whole").text).toMatch(/it is merged into develop\. .* It is merged into main\./);
  git(root, "branch", "--force", "develop", target);
  await octave.look();
  expect(octave.status("Whole").text).toMatch(/develop does not have commit \w{7} any more\. It is merged into main\./);
  // Newer work is followed in both.
  commit(work.checkout, { "more.txt": "more\n" });
  await octave.look();
  expect(octave.status("Whole").text).toContain("Newer commits of it are not in main.");
  merge(root, work.branch);
  await octave.look();
  expect(octave.status("Whole").text).toContain("Newer commits of it are not in develop.");
  expect(octave.status("Whole").text).not.toContain("not in main");
});

test("a second destination is recorded when it is reported after the first merge", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const target = git(root, "rev-parse", "main").trim();
  git(root, "branch", "develop");
  merge(root, work.branch);
  await octave.look();
  git(root, "switch", "--quiet", "develop");
  merge(root, work.branch);
  const claim = { implementationId: work.id, source: work.tip, targetRef: "refs/heads/develop", target };
  await octave.core.confirmMerge(claim);
  await octave.core.confirmMerge(claim);
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead", "merged", "ahead", "merged"]);
  expect(octave.status("Whole").text).toMatch(/it is merged into main\. .* It is merged into develop\./);
});

test("a question that Git could not answer is asked again, although no branch has moved", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  merge(root, work.branch);
  await octave.look();
  git(root, "revert", "--no-edit", "-m1", "HEAD");
  commit(root, { "other.txt": "other\n" });
  const tree = git(root, "rev-parse", "HEAD^{tree}").trim();
  const treeObject = join(root, ".git/objects", tree.slice(0, 2), tree.slice(2));
  expect(existsSync(treeObject)).toBe(true);
  renameSync(treeObject, `${treeObject}-away`);
  await octave.look();
  expect(octave.status("Whole").text).toContain("it is merged into main.");
  renameSync(`${treeObject}-away`, treeObject);
  await octave.look();
  expect(octave.status("Whole").text).toContain("reverted later");
});

test("work that was made anew and merged again is whole", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const amend = (price: string) => {
    write(work.checkout, { "price.txt": price });
    git(work.checkout, "commit", "--quiet", "--all", "--amend", "--message", `Costs ${price}`);
  };
  merge(root, work.branch);
  await octave.look();
  undoLast(root);
  await octave.look();
  amend("3\n");
  await octave.look();
  merge(root, work.branch);
  await octave.look();
  expect(octave.status("Whole").text).toContain("it is merged into main. Git shows commit");
  // The same after a revert, whose commits stay in the history of the destination.
  git(root, "revert", "--no-edit", "-m1", "HEAD");
  await octave.look();
  amend("4\n");
  git(work.checkout, "rebase", "--quiet", "--strategy-option=theirs", "main");
  await octave.look();
  expect(octave.status("Whole").text).toContain("Newer commits of it are not in main.");
  merge(root, work.branch);
  await octave.look();
  expect(octave.status("Whole").text).toContain("it is merged into main. Git shows commit");
});

test("an older commit that is merged again does not hide the newer ones", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  merge(root, work.branch);
  await octave.look();
  undoLast(root);
  await octave.look();
  commit(work.checkout, { "more.txt": "more\n" });
  await octave.look();
  merge(root, work.tip);
  await octave.look();
  expect(octave.status("Whole").text).toContain("it is merged into main.");
  expect(octave.status("Whole").text).toContain("Newer commits of it are not in main.");
});

test("a squash is no merge that Octave can see, and it says so", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  git(root, "merge", "--quiet", "--squash", work.branch);
  git(root, "commit", "--quiet", "--message", "Squashed");
  await octave.look();
  expect(octave.status("Whole").text).toContain("it has commits that main does not have, so Octave knows of no merge. A squash or a rebase would look the same.");
});
