import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { RepositoryDelivery } from "@octave/contracts";
import { completionMigration } from "../../src/completion/migration.ts";
import type { CompletionStep } from "../../src/completion/completions.ts";
import { migrations } from "../../src/migrations.ts";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { Store } from "../../src/store.ts";
import { createRepository, git, write } from "../support/repository.ts";
import { addRepository, commit, eventually, head, launch, mergeAndDie, newFolder, openCore, projectId, remove, stateOf, type Octave } from "./fixture.ts";

let folder: string;
let opened: Octave[];
beforeEach(() => {
  folder = newFolder();
  opened = [];
});
afterEach(async () => {
  for (const octave of opened) await close(octave);
  remove(folder);
});
async function close({ core }: Octave) {
  try {
    core.close();
  } catch {
    // The test closed it.
  }
  await core.settle(5000);
}
function open(afterStep?: (step: CompletionStep) => void | Promise<void>) {
  const octave = openCore(folder, afterStep);
  opened.push(octave);
  return octave;
}

const direct: RepositoryDelivery = { mode: "local", targetRef: "refs/heads/main", removesCheckout: false };

/** A repository with a name for merge commits, and one implementation with one commit. */
async function prepared({ delivery = direct, afterStep, change = { "price.txt": "11\n" } }: { delivery?: RepositoryDelivery | null; afterStep?: (step: CompletionStep) => void | Promise<void>; change?: Record<string, string> | null } = {}) {
  const root = createRepository(join(folder, "app"), { "price.txt": "10\n", "src/keep.txt": "keep\n", ".gitignore": ".env\nnode_modules/\n" });
  git(root, "config", "user.name", "Person");
  git(root, "config", "user.email", "person@example.com");
  const octave = open(afterStep);
  const [repositoryId] = await addRepository(octave, root);
  if (delivery) expect(await octave.complete({ type: "delivery.save", repositoryId: repositoryId!, delivery })).toEqual({ status: "accepted" });
  const work = await launch(octave, repositoryId!);
  const source = change ? commit(work.checkout, change) : head(work.checkout);
  return { octave, root, repositoryId: repositoryId!, source, start: head(root), ...work };
}

let operations = 0;
async function merge(octave: Octave, discussionId: string, more: { token?: string; operationId?: string; removesCheckout?: boolean; ignoredVersion?: string | null } = {}) {
  const token = more.token ?? (await octave.preview(discussionId)).token ?? "none";
  return octave.complete({ type: "completion.merge", discussionId, operationId: `operation-${++operations}`, removesCheckout: false, ignoredVersion: null, ...more, token });
}
const blockOf = async (octave: Octave, discussionId: string) => (await octave.preview(discussionId)).blocked?.code;
const cleaned = (octave: Octave, discussionId: string) => eventually(() => { const { state, issue } = octave.found(discussionId).completion!.cleanup; return state !== "pending" || issue !== null; }, "the cleanup");
/** What agents in another discussion hear about the work. */
const known = (octave: Octave, discussionId: string) => {
  const other = octave.workspace().discussions.find(({ id, homeProjectId }) => id !== discussionId && homeProjectId === projectId)!;
  return octave.core.knowledge.read(other.id, null).candidates.find(({ isEvidence, text }) => isEvidence && text.startsWith("Implementation"))!.text;
};
const parentsOf = (root: string, ref: string) => git(root, "rev-list", "--parents", "-1", ref).trim().split(" ").slice(1);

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
  const target = commit(root, { "third.txt": "two\n" });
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
  await octave.complete({ type: "delivery.save", repositoryId: app!, delivery: { mode: "local", targetRef: "refs/heads/develop", removesCheckout: true } });
  await octave.complete({ type: "delivery.save", repositoryId: second!, delivery: { mode: "manual", targetRef: null, removesCheckout: false } });
  expect(octave.workspace().repositories.map(({ delivery }) => delivery?.mode)).toEqual(["local", "manual"]);
  expect(await octave.complete({ type: "delivery.save", repositoryId: app!, delivery: { mode: "local", targetRef: "refs/heads/nowhere", removesCheckout: true } })).toEqual({ status: "rejected", reason: "unknown-branch" });

  const { discussionId, checkout } = await launch(octave, app!, { baseRef: "refs/heads/develop", targetRef: "refs/heads/develop" });
  const source = commit(checkout, { "price.txt": "11\n" });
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
  await octave.complete({ type: "delivery.save", repositoryId, delivery: { mode: null, targetRef: "refs/heads/develop", removesCheckout: true } });
  await octave.complete({ type: "completion.choose-mode", discussionId, mode: "local" });
  expect(octave.workspace().repositories[0]!.delivery).toEqual({ mode: "local", targetRef: "refs/heads/develop", removesCheckout: true });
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
  const target = commit(root, { "other.txt": "1\n" });
  expect(await merge(octave, discussionId, { token: second.token! })).toEqual({ status: "rejected", reason: "stale" });
  expect(head(root, "main")).toBe(target);
  expect(octave.found(discussionId).completion).toBeNull();
});

test("a double click merges once, and so do two clicks with different IDs", async () => {
  const { octave, root, discussionId, start } = await prepared();
  commit(root, { "other.txt": "1\n" });
  const token = (await octave.preview(discussionId)).token!;
  const command = { type: "completion.merge", discussionId, operationId: "same", token, removesCheckout: false, ignoredVersion: null } as const;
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
  const second = commit(other.checkout, { "other.txt": "1\n" });
  const [one, two] = [(await octave.preview(discussionId)).token!, (await octave.preview(other.discussionId)).token!];
  const answers = await Promise.all([merge(octave, discussionId, { token: one }), merge(octave, other.discussionId, { token: two })]);
  expect(answers.map(({ status }) => status).sort()).toEqual(["merged", "rejected"]);
  expect(answers).toContainEqual({ status: "rejected", reason: "stale" });
  for (const id of [discussionId, other.discussionId]) if (!octave.found(id).completion) expect(await merge(octave, id)).toMatchObject({ status: "merged" });
  expect(git(root, "merge-base", "--is-ancestor", second, "main")).toBe("");
  expect(git(root, "status", "--porcelain")).toBe("");
});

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
  expect(await merge(octave, discussionId)).toMatchObject({ status: "rejected", reason: "not-merged", message: expect.stringContaining(".env") });
  expect(stateOf(root)).toEqual(before);
  expect(head(root, "main")).toBe(start);
  // It is no merge, so the next one is possible.
  rmSync(join(root, ".env"));
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
});

test("shows a conflict without leaving one behind, and only drafts the request to resolve it", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  const target = commit(root, { "price.txt": "20\n" });
  const before = [stateOf(root), stateOf(checkout)];
  expect(await octave.preview(discussionId)).toMatchObject({ token: null, result: null, blocked: { code: "conflicts", files: ["price.txt"], count: 1 } });
  expect([stateOf(root), stateOf(checkout)]).toEqual(before);
  const count = octave.agent.runs.length;
  expect(await octave.complete({ type: "completion.draft-resolution", discussionId })).toEqual({ status: "accepted" });
  await octave.complete({ type: "completion.draft-resolution", discussionId });
  const draft = octave.workspace().drafts[discussionId]!;
  expect(draft.split(target)).toHaveLength(2);
  expect(draft).toContain("the one merge that I allow");
  expect(octave.agent.runs).toHaveLength(count);

  expect(() => git(checkout, "merge", "main")).toThrow();
  expect(await blockOf(octave, discussionId)).toBe("checkout-busy");
  const source = commit(checkout, { "price.txt": "21\n" });
  expect(await merge(octave, discussionId)).toMatchObject({ status: "merged" });
  expect(head(root, "main")).toBe(source);
});

test("names every other reason", async () => {
  const { octave, root, checkout, discussionId, source } = await prepared({ change: null });
  expect(await blockOf(octave, discussionId)).toBe("no-commits");
  write(checkout, { "new.txt": "1\n" });
  expect(await octave.preview(discussionId)).toMatchObject({ blocked: { code: "uncommitted", files: ["new.txt"] }, uncommitted: { count: 1 } });
  const tip = commit(checkout, { "price.txt": "11\n" });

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
  expect(preview.ignored?.personal).toContain("price.txt");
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
  const target = commit(root, { "price.txt": "20\n" });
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
  const target = commit(root, { "price.txt": "20\n" });
  write(checkout, { "price.txt": "21\n" });
  const token = (await octave.preview(discussionId)).uncommitted!.commitToken!;
  expect(await merge(octave, discussionId, { token })).toMatchObject({ reason: "not-merged" });
  expect(head(root)).toBe(target);
  expect(git(root, "show", `${branch}:price.txt`)).toBe("21\n");
  expect(await blockOf(octave, discussionId)).toBe("conflicts");
});

test("asks the agent to commit exactly the files that were shown", async () => {
  const { octave, checkout, discussionId } = await prepared();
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
  expect(prompt).toContain('- "a b.txt"');
  expect(prompt).toContain('- "price.txt"');
  expect(prompt).not.toContain("late.txt");
  // Nothing was staged by Octave.
  expect(git(checkout, "diff", "--cached", "--name-only")).toBe("");
});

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

test("keeps ignored files that may be the only copy until the person agrees to lose exactly those", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  write(checkout, { ".env": "secret\n", "node_modules/a.js": "1" });
  const { ignored } = await octave.preview(discussionId);
  expect(ignored).toMatchObject({ rebuildable: ["node_modules/"], personal: [".env"], personalCount: 1 });
  expect(await merge(octave, discussionId, { removesCheckout: true })).toMatchObject({ status: "merged" });
  await cleaned(octave, discussionId);
  expect(octave.found(discussionId).completion).toMatchObject({ status: "merged", cleanup: { state: "pending", issue: { code: "ignored-files", message: expect.stringContaining(".env") } } });
  expect(readFileSync(join(checkout, ".env"), "utf8")).toBe("secret\n");
  const merged = head(root, "main");

  expect(await octave.complete({ type: "completion.keep", discussionId })).toEqual({ status: "accepted" });
  expect(octave.found(discussionId).completion!.cleanup.state).toBe("kept");
  expect(await octave.complete({ type: "completion.clean-up", discussionId, ignoredVersion: ignored!.version })).toEqual({ status: "accepted" });
  await cleaned(octave, discussionId);
  expect(octave.found(discussionId).completion!.cleanup.state).toBe("removed");
  expect(existsSync(checkout)).toBe(false);
  expect(head(root, "main")).toBe(merged);
});

test("a program, new edits and new commits each stop the cleanup, and trying again never merges again", async () => {
  const { octave, root, checkout, discussionId } = await prepared();
  write(checkout, { ".env": "secret\n" });
  const { version } = (await octave.preview(discussionId)).ignored!;
  const terminal = spawn("/bin/sleep", ["60"], { cwd: checkout, stdio: "ignore" });
  await new Promise((done) => terminal.once("spawn", done));
  const issue = () => octave.found(discussionId).completion!.cleanup.issue?.code;
  const retry = async () => {
    await octave.complete({ type: "completion.clean-up", discussionId, ignoredVersion: null });
    await cleaned(octave, discussionId);
  };
  try {
    await merge(octave, discussionId, { removesCheckout: true, ignoredVersion: version });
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
  const late = commit(checkout, {});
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
  const target = commit(root, { "other.txt": "1\n" });
  const { token } = await octave.preview(discussionId);
  await close(octave);
  const command = { type: "completion.merge", discussionId, operationId: "killed", token: token!, removesCheckout: true, ignoredVersion: null } as const;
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
  await mergeAndDie({ folder, killAt: "recorded", command: { type: "completion.merge", discussionId, operationId: "killed", token: token!, removesCheckout: false, ignoredVersion: null } });
  // As if Git had been stopped while it wrote the files.
  writeFileSync(join(root, "price.txt"), "11\n");
  const again = open();
  await eventually(() => again.found(discussionId).completion?.status === "uncertain", "the look at Git");
  expect(again.found(discussionId).completion!.issue!.code).toBe("files-uncertain");
  expect(await merge(again, discussionId, { token: "any" })).toEqual({ status: "rejected", reason: "already-started" });
  const moved = commit(root, { "price.txt": "10\n", "other.txt": "1\n" });
  await again.complete({ type: "completion.check", discussionId });
  expect(again.found(discussionId).completion!.issue!.code).toBe("target-moved");
  await again.complete({ type: "completion.discard", discussionId });
  expect(again.found(discussionId).completion).toBeNull();
  expect(head(root, "main")).toBe(moved);
  expect(await merge(again, discussionId)).toMatchObject({ status: "merged" });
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
  // What came after it goes too, so the upgrade can do all of it again.
  database.exec(`ALTER TABLE runs DROP COLUMN finished_ms; ALTER TABLE runs DROP COLUMN started_ms; ALTER TABLE projects DROP COLUMN auto_permissions; DROP TABLE memory_lifecycle_items; DROP TABLE memory_lifecycle_events; DROP TABLE implementation_completions; DROP TABLE repository_delivery; ALTER TABLE implementations DROP COLUMN target_ref; PRAGMA user_version = ${at}`);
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
