import { chmodSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ReviewReadCommand, ReviewResults } from "@octave/contracts";
import { expect, test } from "vitest";
import { captureTree } from "../src/review/snapshot.ts";
import { createRepository, fingerprint, git, write } from "./support/repository.ts";
import { Crew, folder, idOf, prepared, reaches, start, until, type Octave } from "./support/implementations.ts";

const refs = (root: string) => git(root, "for-each-ref", "--format=%(refname)", "refs/octave").split("\n").filter((ref) => ref !== "");
const turnsOf = (octave: Octave, discussionId: string) => octave.workspace().turns.filter((turn) => turn.discussionId === discussionId);

async function filesOf(octave: Octave, discussionId: string, runId?: string) {
  const { repositoryId } = octave.found(discussionId);
  const result = await octave.core.review.read({ type: "review.files", discussionId, repositoryId, ...(runId && { runId }) }) as ReviewResults["review.files"];
  if (result.status !== "loaded") throw new Error(result.reason);
  return { lines: result.changes.lines, files: result.changes.files.map(({ path, status }) => `${status} ${path}`), changes: result.changes };
}

async function sidesOf(octave: Octave, discussionId: string, path: string, runId?: string) {
  const { repositoryId } = octave.found(discussionId);
  const command: ReviewReadCommand = { type: "review.file", discussionId, repositoryId, path, ...(runId && { runId }) };
  const result = await octave.core.review.read(command) as ReviewResults["review.file"];
  if (result.status !== "loaded") return result.reason;
  const { original, current } = result.file;
  return [original, current].map((side) => (side.type === "text" ? side.text : side.type));
}

/** An implementation whose first agent waits in its checkout. */
async function working() {
  const all = await prepared();
  const discussionId = idOf(all.octave.launch(all.request()));
  await until(() => expect(all.crew.workers).toHaveLength(1));
  const ended = (count: number) => until(() => expect(turnsOf(all.octave, discussionId).filter(({ state }) => state === "finished")).toHaveLength(count));
  /** One message, what its agent does, and the end of it. */
  const turn = async (text: string, work: (checkout: string) => void) => {
    const { workers } = all.crew;
    const [count, before] = [workers.length, turnsOf(all.octave, discussionId).length];
    expect(all.octave.submit(discussionId, `submission-${count}`, text)).toMatchObject({ status: "accepted" });
    await until(() => expect(workers).toHaveLength(count + 1));
    const worker = workers.at(-1)!;
    work(worker.folder);
    worker.reply();
    await ended(before + 1);
    return worker.run.runId;
  };
  return { ...all, discussionId, first: all.crew.workers[0]!, ended, turn };
}

test("completed activity separates counts, ordered calls and details by turn", async () => {
  const { octave, crew, first, ended, turn } = await working();
  const { runId } = first.run;
  const call = { type: "activity", activityId: "a", tool: "Bash", title: "Check prices" } as const;
  first.send({ ...call, status: "running" });
  first.send({ ...call, activityId: "b", title: "Check sizes", status: "completed" });
  first.send({ ...call, status: "failed", detail: "No prices found" });
  first.reply();
  await ended(1);
  const second = await turn("Try again", () => crew.workers.at(-1)!.send({ ...call, status: "completed", detail: "Found two prices" }));
  const snapshot = octave.workspace();
  expect(snapshot.runs.find(run => run.id === runId)).toMatchObject({ activityCount: 2 });
  expect(snapshot.runs.find(run => run.id === second)).toMatchObject({ activityCount: 1 });
  expect(JSON.stringify(snapshot)).not.toMatch(/Check prices|No prices found|Found two prices/);
  const actions = octave.core.handle({ type: "activity.list", runId });
  expect(actions).toEqual([
    { id: expect.any(String), title: "Check prices", status: "failed" },
    { id: expect.any(String), title: "Check sizes", status: "completed" },
  ]);
  const actionId = actions[0]!.id;
  expect(octave.core.handle({ type: "activity.detail", runId, actionId })).toContain("No prices found");
  expect(octave.core.handle({ type: "activity.detail", runId: second, actionId })).toBeNull();
});

test("each turn keeps its own net changes, also of a file that a later one changes again", async () => {
  const { octave, discussionId, first, ended, turn, root } = await working();
  write(first.folder, { "price.txt": "10\n11\n", "new.txt": "one\ntwo\n", "undone.txt": "not for long\n" });
  rmSync(join(first.folder, "src/keep.txt"));
  rmSync(join(first.folder, "undone.txt"));
  first.reply();
  await ended(1);
  const { runId } = first.run;
  expect(turnsOf(octave, discussionId)).toEqual([{ runId, discussionId, number: 1, title: "Fix the price", state: "finished", files: 3, added: 3, removed: 1 }]);

  // Neither turn. The person did this in between.
  write(first.folder, { "mine.txt": "mine\n" });
  const second = await turn("Now 12\nand some details", (checkout) => {
    git(checkout, "add", "--all");
    git(checkout, "commit", "--quiet", "--message", "Work");
    write(checkout, { "price.txt": "10\n12\n" });
  });

  expect(turnsOf(octave, discussionId)[1]).toMatchObject({ number: 2, title: "Now 12", files: 1, added: 1, removed: 1 });
  expect(await filesOf(octave, discussionId, runId)).toMatchObject({ files: ["new new.txt", "changed price.txt", "deleted src/keep.txt"], lines: { added: 3, removed: 1 } });
  expect(await sidesOf(octave, discussionId, "price.txt", runId)).toEqual(["10\n", "10\n11\n"]);
  expect(await sidesOf(octave, discussionId, "new.txt", runId)).toEqual(["absent", "one\ntwo\n"]);
  expect(await sidesOf(octave, discussionId, "src/keep.txt", runId)).toEqual(["keep\n", "absent"]);
  expect(await sidesOf(octave, discussionId, "undone.txt", runId)).toBe("not-changed");
  expect((await filesOf(octave, discussionId, second)).files).toEqual(["changed price.txt"]);
  expect(await sidesOf(octave, discussionId, "price.txt", second)).toEqual(["10\n11\n", "10\n12\n"]);

  // Everything together, with what the person did.
  // The list comes first, and its numbers with the next look.
  expect((await filesOf(octave, discussionId)).lines).toBeUndefined();
  expect(await filesOf(octave, discussionId)).toMatchObject({ files: ["new mine.txt", "new new.txt", "changed price.txt", "deleted src/keep.txt"], lines: { added: 4, removed: 1 } });
  expect(await sidesOf(octave, discussionId, "price.txt")).toEqual(["10\n", "10\n12\n"]);
  expect(refs(root)).toHaveLength(4);
  // Nobody sees them in the history.
  expect(git(root, "log", "--all", "--format=%s").trim().split("\n").sort()).toEqual(["Start", "Work"]);
});

test("a working turn is compared with its start, and an undone edit leaves nothing behind", async () => {
  const { octave, discussionId, first, ended } = await working();
  const { runId } = first.run;
  expect(turnsOf(octave, discussionId)).toMatchObject([{ state: "working", files: 0 }]);
  write(first.folder, { "price.txt": "11\n" });
  await filesOf(octave, discussionId, runId);
  const before = await filesOf(octave, discussionId, runId);
  expect(before).toMatchObject({ files: ["changed price.txt"], lines: { added: 1, removed: 1 } });
  expect(await sidesOf(octave, discussionId, "price.txt", runId)).toEqual(["10\n", "11\n"]);
  write(first.folder, { "new.txt": "new\n" });
  expect(await filesOf(octave, discussionId, runId)).toMatchObject({ files: ["new new.txt", "changed price.txt"], lines: { added: 2, removed: 1 } });
  // Staging, committing and undoing are no changes of their own.
  git(first.folder, "add", "--all");
  git(first.folder, "commit", "--quiet", "--message", "Work");
  write(first.folder, { "price.txt": "10\n" });
  expect((await filesOf(octave, discussionId, runId)).files).toEqual(["new new.txt"]);
  const live = (await filesOf(octave, discussionId, runId)).changes.files;
  first.reply();
  await ended(1);
  expect(turnsOf(octave, discussionId)).toMatchObject([{ files: 1, added: 1, removed: 0 }]);
  // The same content has the same version before and after, so an open file does not count as changed.
  expect((await filesOf(octave, discussionId, runId)).changes.files).toEqual(live);
});

test("files that Git does not track yet count from the start of a turn", async () => {
  const { octave, discussionId, first, ended, turn } = await working();
  write(first.folder, { "draft.txt": "one\n", "same.txt": "same\n", "hidden.txt": "kept\n" });
  first.reply();
  await ended(1);
  expect(octave.submit(discussionId, "submission-live", "More")).toMatchObject({ status: "accepted" });
  await until(() => expect(turnsOf(octave, discussionId)).toHaveLength(2));
  const { crew } = octave;
  await until(() => expect(crew.workers).toHaveLength(2));
  const second = crew.workers[1]!;
  expect((await filesOf(octave, discussionId, second.run.runId)).files).toEqual([]);
  write(second.folder, { "draft.txt": "one\ntwo\n", ".gitignore": "hidden.txt\n" });
  const expected = ["new .gitignore", "changed draft.txt"];
  expect((await filesOf(octave, discussionId, second.run.runId)).files).toEqual(expected);
  second.reply();
  await ended(2);
  // It is ignored now, and still there.
  expect((await filesOf(octave, discussionId, second.run.runId)).files).toEqual(expected);
  const third = await turn("Remove it", (checkout) => rmSync(join(checkout, "draft.txt")));
  expect((await filesOf(octave, discussionId, third)).files).toEqual(["deleted draft.txt"]);
});

test("a turn that was stopped, failed or cut off by a restart is captured as well", async () => {
  const { octave, discussionId, first, ended } = await working();
  write(first.folder, { "price.txt": "11\n" });
  octave.handle({ type: "run.cancel", runId: first.run.runId });
  await ended(1);
  expect(turnsOf(octave, discussionId)).toMatchObject([{ files: 1, added: 1, removed: 1 }]);

  expect(octave.submit(discussionId, "submission-2", "Again")).toMatchObject({ status: "accepted" });
  await until(() => expect(octave.crew.workers).toHaveLength(2));
  write(first.folder, { "price.txt": "12\n" });
  octave.crew.workers[1]!.send({ type: "failed", code: "backend-error" });
  await ended(2);

  expect(octave.submit(discussionId, "submission-3", "Once more")).toMatchObject({ status: "accepted" });
  await until(() => expect(octave.crew.workers).toHaveLength(3));
  write(first.folder, { "price.txt": "13\n" });
  octave.core.close();
  await octave.core.settle(3000);
  const again = start(new Crew(), { defaults: { isCapturing: false } });
  await until(() => expect(turnsOf(again, discussionId).map(({ state }) => state)).toEqual(["finished", "finished", "finished"]));
  const [one, , three] = turnsOf(again, discussionId);
  expect(await sidesOf(again, discussionId, "price.txt", three!.runId)).toEqual(["12\n", "13\n"]);
  expect(await sidesOf(again, discussionId, "price.txt", one!.runId)).toEqual(["10\n", "11\n"]);
});

test("a message that goes on in the same connection is a turn of its own", async () => {
  const { octave, discussionId, first, ended } = await working();
  write(first.folder, { "price.txt": "11\n" });
  // It does not say what became of the message before its reply is complete.
  const { crew } = octave;
  crew.holdsSteers = true;
  const { runId } = first.run;
  octave.handle({ type: "message.steer", discussionId, submissionId: "steer-1", runId, text: "Also a note", draft: { text: "Also a note", commentIds: [] } });
  first.send({ type: "session", providerSessionId: "provider", effective: null });
  first.send({ type: "text", text: "Done." });
  first.send({ type: "completed" });
  await ended(1);
  first.link.pendingSteers.length = 0;
  first.send({ type: "steer-read", submissionId: "steer-1", startsRun: true });
  await until(() => expect(turnsOf(octave, discussionId)).toMatchObject([{ state: "finished" }, { state: "working", title: "Also a note" }]));
  write(first.folder, { "note.txt": "note\n" });
  const next = turnsOf(octave, discussionId)[1]!.runId;
  await expect.poll(async () => (await filesOf(octave, discussionId, next)).files).toEqual(["new note.txt"]);
  first.send({ type: "text", text: "And the note." });
  first.send({ type: "completed" });
  await ended(2);
  expect((await filesOf(octave, discussionId, runId)).files).toEqual(["changed price.txt"]);
  expect((await filesOf(octave, discussionId, next)).files).toEqual(["new note.txt"]);
});

test("closing releases the snapshots of one session, and reopening starts a new history", async () => {
  const { octave, discussionId, first, ended, turn, root, request } = await working();
  write(first.folder, { "price.txt": "11\n" });
  first.reply();
  await ended(1);
  const other = idOf(octave.launch(request({ launchId: "launch-2" })));
  await until(() => expect(octave.crew.workers).toHaveLength(2));
  const [, second] = octave.crew.workers;
  write(second!.folder, { "price.txt": "20\n" });
  second!.reply();
  await until(() => expect(turnsOf(octave, other)).toMatchObject([{ state: "finished" }]));
  expect(refs(root)).toHaveLength(4);
  const files = (path: string) => Object.fromEntries(Object.entries(fingerprint(path)).filter(([name]) => name !== "" && name !== ".git"));
  const state = () => ({ branches: git(root, "for-each-ref", "refs/heads"), checkouts: [first, second!].map((worker) => [files(worker.folder), git(worker.folder, "status", "--porcelain")]) });
  const before = state();
  const { repositoryId } = octave.found(discussionId);
  const { path, version } = (await filesOf(octave, discussionId, first.run.runId)).changes.files[0]!;
  octave.handle({ type: "review.mark-viewed", discussionId, repositoryId, path, version, isViewed: true, runId: first.run.runId });
  expect((await filesOf(octave, discussionId, first.run.runId)).changes.files).toMatchObject([{ viewed: "yes" }]);
  // All changes have marks of their own.
  expect((await filesOf(octave, discussionId)).changes.files).toMatchObject([{ viewed: "no" }]);

  octave.handle({ type: "discussion.close", discussionId });
  expect(turnsOf(octave, discussionId)).toEqual([]);
  expect(octave.events.findLast(({ type }) => type === "turns.changed")).toMatchObject({ discussionId, turns: [] });
  await until(() => expect(refs(root)).toHaveLength(2));
  expect(state()).toEqual(before);
  expect(await sidesOf(octave, other, "price.txt", second!.run.runId)).toEqual(["10\n", "20\n"]);
  expect(await sidesOf(octave, discussionId, "price.txt", first.run.runId)).toBe("unknown-turn");
  // A run of one session says nothing about another.
  expect(await sidesOf(octave, discussionId, "price.txt", second!.run.runId)).toBe("unknown-turn");

  octave.handle({ type: "discussion.reopen", discussionId });
  expect(turnsOf(octave, discussionId)).toEqual([]);
  await turn("Go on", (checkout) => write(checkout, { "price.txt": "12\n" }));
  expect(turnsOf(octave, discussionId)).toMatchObject([{ number: 1, title: "Go on", files: 1 }]);
  expect(refs(root)).toHaveLength(4);
});

test("snapshots that a crash left behind are released at the next start", async () => {
  const { octave, discussionId, first, ended, root } = await working();
  first.reply();
  await ended(1);
  // Ends before the refs are gone.
  octave.handle({ type: "discussion.close", discussionId });
  octave.core.close();
  await octave.core.settle(3000);
  expect(refs(root)).toHaveLength(2);
  start(new Crew(), { defaults: { isCapturing: false } });
  await until(() => expect(refs(root)).toEqual([]));
});

test("an agent still works when its files cannot be captured, and the turn says so", async () => {
  const { octave, root, request, crew } = await prepared();
  // Git cannot put a ref below another one.
  git(root, "update-ref", "refs/octave", "HEAD");
  const discussionId = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  await reaches(octave, discussionId, "started");
  const { runId } = crew.workers[0]!.run;
  expect(turnsOf(octave, discussionId)).toMatchObject([{ state: "unavailable", files: 0 }]);
  crew.workers[0]!.reply();
  expect(await sidesOf(octave, discussionId, "price.txt", runId)).toBe("unknown-turn");
  expect(octave.records).toContainEqual({ name: "turn.capture-failed", reason: "unexpected" });
});

test("a capture leaves the checkout alone, runs none of its programs, and gets past what it cannot read", async () => {
  const root = createRepository(join(folder, "odd"), { "a.txt": "a\n", "crlf.txt": "one\n", ".gitattributes": "*.big filter=big\n*.txt text\n", ".gitignore": "ignored\n" });
  const marker = join(folder, "ran");
  git(root, "config", "filter.big.clean", `touch '${marker}'; cat`);
  git(root, "config", "filter.big.required", "true");
  git(root, "config", "core.safecrlf", "true");
  git(root, "config", "hook.spy.command", `touch '${marker}'`);
  git(root, "config", "--add", "hook.spy.event", "post-index-change");
  git(root, "init", "--quiet", "nested");
  write(root, { "a.txt": "b\n", "one.big": "big\n", "crlf.txt": "one\r\ntwo\n", "secret.txt": "secret\n", ignored: "no\n", "in a [folder]/ü.txt": "u\n" });
  chmodSync(join(root, "secret.txt"), 0);
  const before = Object.fromEntries(Object.entries(fingerprint(root)).filter(([path]) => !path.startsWith(".git/objects")));
  const tree = await captureTree(root);
  expect(Object.fromEntries(Object.entries(fingerprint(root)).filter(([path]) => !path.startsWith(".git/objects")))).toEqual(before);
  expect(existsSync(marker)).toBe(false);
  expect(git(root, "-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", tree).trim().split("\n")).toEqual([".gitattributes", ".gitignore", "a.txt", "crlf.txt", "in a [folder]/ü.txt", "one.big"]);
  expect(git(root, "show", `${tree}:a.txt`)).toBe("b\n");
});
