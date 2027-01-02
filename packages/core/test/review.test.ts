import { generatedImages, previewFile } from "../src/review/preview.ts";
import { linkSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { InvalidCommandError, parseCommand, readCodeComments, renderMessage, type CodeComment, type CoreCommand, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { migrations } from "../src/migrations.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { Store } from "../src/store.ts";
import { createRepository, write } from "./support/repository.ts";
import { databasePath } from "./support/database.ts";
import { repositoryCopies } from "./support/repository-copies.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-review-")));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const { diagnostics, checkout, octave: octaveProject, oes } = fixtureIds;

function start() {
  const events: WorkspaceEvent[] = [];
  const agent = new ScriptedAgent({ script: scenarios["busy-workspace"].script });
  const core = Core.start({ projectsFolder: join(folder, "projects"), databasePath: databasePath(folder), scenario: scenarios["busy-workspace"], agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const review = (discussionId: string = diagnostics) => {
    const result = handle({ type: "review.get", discussionId });
    if (result.status !== "loaded") throw new Error(result.reason);
    return result.review;
  };
  const add = async (projectId: string, ...paths: string[]) => {
    for (const path of paths) await core.review.read({ type: "repository.inspect", path });
    return handle({ type: "repositories.save", projectId, paths });
  };
  const files = async (discussionId: string, repositoryId: string) => (await core.review.read({ type: "review.files", discussionId, repositoryId })) as { status: string; reason?: string; changes: { files: { path: string; version: string; viewed: string }[] } };
  return { core, agent, events, handle, review, add, files, workspace: () => handle({ type: "workspace.get" }) };
}

const copyApp = repositoryCopies(root => createRepository(root, { "a.ts": "a\n" }));
const app = () => copyApp(join(folder, "app"));
const comment = (repositoryId: string, more: Partial<CodeComment> = {}): CodeComment => ({ id: "c1", discussionId: diagnostics, repositoryId, repositoryName: "app", path: "a.ts", side: "current", start: 1, end: 2, excerpt: "b\nc", revision: { head: null, version: "v1" }, text: "Why?", isAdded: true, ...more });

test("a project has any number of checkouts, and only folders that a person picked", async () => {
  const octave = start();
  expect(octave.workspace().repositories).toEqual([]);
  expect(octave.review()).toMatchObject({ repositories: [], repositoryId: null, view: "unified", path: null });
  const [one, two] = [app(), createRepository(join(folder, "site"), {})];
  expect(octave.handle({ type: "repositories.save", projectId: octaveProject, paths: [one] })).toEqual({ status: "rejected", reason: "unknown-repository" });
  expect(await octave.add(octaveProject, one, two)).toEqual({ status: "accepted" });
  expect(octave.workspace().repositories).toMatchObject([{ projectId: octaveProject, path: one, name: "app" }, { path: two, name: "site" }]);
  expect(octave.events.at(-1)).toMatchObject({ type: "repositories.changed", projectId: octaveProject, repositories: [{ path: one }, { path: two }] });
  // With several, the person has to choose.
  expect(octave.review().repositoryId).toBeNull();
  const id = octave.review().repositories[0]!.id;
  octave.core.close();

  // After a restart the list can still be shortened and put back, and a checkout keeps its ID.
  const again = start();
  expect(again.handle({ type: "repositories.save", projectId: octaveProject, paths: [two] })).toEqual({ status: "accepted" });
  expect(again.review()).toMatchObject({ repositories: [{ path: two }] });
  await again.add(octaveProject, two, one);
  expect(again.review().repositories.map(({ id, name }) => [id === again.review().repositories[0]!.id, name])).toEqual([[true, "site"], [false, "app"]]);
  expect(again.review().repositories[1]!.id).toBe(id);
  again.core.close();
});

test("a discussion reaches the checkouts of its own projects and no others", async () => {
  const octave = start();
  await octave.add(octaveProject, app());
  await octave.add(oes, createRepository(join(folder, "fares"), {}));
  // The checkout discussion is at home in OES and shown in Octave.
  expect(octave.review(checkout).repositories.map(({ name, projectName }) => [name, projectName])).toEqual([["fares", "OES"], ["app", "Octave"]]);
  expect(octave.review(diagnostics).repositories.map(({ name }) => name)).toEqual(["app"]);
  const fares = octave.review(checkout).repositories[0]!.id;
  const rejected = { status: "rejected", reason: "unknown-repository" };
  expect(await octave.files(diagnostics, fares)).toEqual(rejected);
  expect(await octave.core.review.read({ type: "review.file", discussionId: diagnostics, repositoryId: fares, path: "a.ts" })).toEqual(rejected);
  expect(octave.handle({ type: "review.choose", discussionId: diagnostics, repositoryId: fares, view: "split", path: null })).toEqual(rejected);
  expect(octave.handle({ type: "code-comment.save", comment: comment(fares) })).toEqual(rejected);
  octave.core.close();
});

test("viewed files are remembered by their content, for each discussion", async () => {
  const octave = start();
  const root = app();
  await octave.add(octaveProject, root);
  const repositoryId = octave.review().repositoryId!;
  const viewed = async (discussionId: string = diagnostics) => (await octave.files(discussionId, repositoryId)).changes.files[0]!;
  const mark = async (isViewed: boolean) => {
    const { path, version } = await viewed();
    octave.handle({ type: "review.mark-viewed", discussionId: diagnostics, repositoryId, path, version, isViewed });
  };
  write(root, { "a.ts": "b\n" });
  await mark(true);
  expect(await viewed()).toMatchObject({ viewed: "yes" });
  expect(await viewed(checkout)).toMatchObject({ viewed: "no" });
  write(root, { "a.ts": "c\n" });
  expect(await viewed()).toMatchObject({ viewed: "changed" });
  write(root, { "a.ts": "b\n" });
  expect(await viewed()).toMatchObject({ viewed: "yes" });
  await mark(false);
  expect(await viewed()).toMatchObject({ viewed: "no" });
  octave.core.close();
});

test("the place in a review and unfinished words survive a restart, and only an added comment is in the draft", async () => {
  const octave = start();
  await octave.add(octaveProject, app());
  const repositoryId = octave.review().repositoryId!;
  octave.handle({ type: "review.choose", discussionId: diagnostics, repositoryId, view: "split", path: "a.ts" });
  octave.handle({ type: "review.resize", width: 300 });
  const before = octave.events.length;
  expect(octave.handle({ type: "code-comment.save", comment: comment(repositoryId, { isAdded: false }) })).toEqual({ status: "accepted" });
  expect(octave.events).toHaveLength(before);
  expect(octave.workspace().codeComments).toEqual([]);
  octave.core.close();

  const again = start();
  expect(again.review()).toMatchObject({ repositoryId, view: "split", path: "a.ts", treeWidth: 300, comments: [{ id: "c1", isAdded: false }] });
  again.handle({ type: "code-comment.save", comment: comment(repositoryId, { text: "Really?" }) });
  expect(again.workspace()).toMatchObject({ codeComments: [{ text: "Really?", isAdded: true }], drafts: { [diagnostics]: "Keep the last few events before a disconnect, " } });
  // Neither its place nor its lines can change any more, and it does not leave the draft by itself.
  expect(again.handle({ type: "code-comment.save", comment: comment(repositoryId, { start: 2, end: 3 }) })).toMatchObject({ reason: "unknown-source" });
  expect(again.handle({ type: "code-comment.save", comment: comment(repositoryId, { id: "c2", end: 5 }) })).toMatchObject({ reason: "unknown-source" });
  again.handle({ type: "code-comment.save", comment: comment(repositoryId, { isAdded: false }) });
  expect(again.workspace().codeComments).toHaveLength(1);
  // The words belong to the discussion, also when the checkout leaves the project.
  again.handle({ type: "repositories.save", projectId: octaveProject, paths: [] });
  expect(again.workspace().codeComments).toHaveLength(1);
  expect(await again.core.review.read({ type: "review.check", discussionId: diagnostics })).toEqual({ c1: "unavailable" });
  expect(again.handle({ type: "code-comment.remove", discussionId: diagnostics, commentId: "c1" })).toEqual({ status: "accepted" });
  expect(again.events.at(-1)).toMatchObject({ type: "comments.removed", commentIds: ["c1"] });
  again.core.close();
});

test("a comment leaves the draft with its message, and an unfinished one stays", async () => {
  const octave = start();
  await octave.add(octaveProject, app());
  const repositoryId = octave.review().repositoryId!;
  const added = comment(repositoryId);
  octave.handle({ type: "code-comment.save", comment: added });
  octave.handle({ type: "code-comment.save", comment: comment(repositoryId, { id: "c2", isAdded: false }) });
  const text = renderMessage("Look here", [], [added]);
  octave.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "one", text, selection: sampleSelection, draft: { text: "Look here", commentIds: ["c1", "c2"] } });
  expect(octave.workspace()).toMatchObject({ codeComments: [] });
  expect(octave.workspace().entries.find(({ id }) => id === `${runIdFor("one")}-request`)!.text).toBe(text);
  expect(octave.review().comments.map(({ id }) => id)).toEqual(["c2"]);
  expect(octave.handle({ type: "code-comment.save", comment: added })).toEqual({ status: "rejected", reason: "already-sent" });
  const edit = { type: "code-comment.save", comment: { ...added, text: "Later change" }, recoveryId: "c3" } as const;
  expect(parseCommand(edit)).toEqual(edit);
  expect(octave.handle({ ...edit, recoveryId: "c2" })).toEqual({ status: "rejected", reason: "already-sent" });
  expect(octave.handle({ ...edit, comment: { ...edit.comment, path: "other.ts" } })).toEqual({ status: "rejected", reason: "unknown-source" });
  expect(octave.handle(edit)).toEqual({ status: "recovered" });
  expect(octave.handle(edit)).toEqual({ status: "rejected", reason: "already-sent" });
  expect(octave.review().comments).toMatchObject([{ id: "c2", text: added.text }, { id: "c3", text: "Later change", isAdded: false }]);
  expect(octave.workspace().codeComments).toEqual([]);
  expect(octave.workspace().entries.find(({ id }) => id === `${runIdFor("one")}-request`)!.text).toBe(text);
  octave.handle({ type: "code-comment.remove", discussionId: diagnostics, commentId: "c1" });
  octave.core.close();
});

test("a discussion that starts with a comment on code is named after the person's words", async () => {
  const octave = start();
  await octave.add(octaveProject, app());
  const titleOf = (discussionId: string, typed: string) => {
    octave.handle({ type: "discussion.create", discussionId, projectId: octaveProject });
    const added = comment(octave.review(discussionId).repositoryId!, { id: `${discussionId}-c`, discussionId, text: "Name this better" });
    octave.handle({ type: "code-comment.save", comment: added });
    const text = renderMessage(typed, [], [added]);
    expect(octave.handle({ type: "message.submit", discussionId, submissionId: `${discussionId}-s`, text, selection: sampleSelection, draft: { text: typed, commentIds: [added.id] } })).toMatchObject({ status: "accepted" });
    return octave.workspace().discussions.find(({ id }) => id === discussionId)!.title;
  };
  expect(titleOf("typed", "Simplify the approval flow")).toBe("Simplify the approval flow");
  expect(titleOf("only-comment", "")).toBe("Name this better");
  octave.core.close();
});

test("a message that was not read gives its comments back to the draft", () => {
  const store = new Store(join(folder, "octave.db"));
  store.addProject({ id: "p", name: "P", color: "#000000", agentOverride: null });
  store.addDiscussion({ id: "d", title: "D", isTitleProvisional: false, homeProjectId: "p", linkedProjectIds: [], closedAt: null, agent: null });
  store.addRun({ id: "r", discussionId: "d", submissionId: "s", status: "streaming", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: "c", sessionId: null, origin: "user" });
  store.review.setRepositories("p", ["/app"]);
  const added = comment(store.review.repositories("p")[0]!.id, { discussionId: "d" });
  store.review.saveComment(added);
  expect(store.addSteer({ id: "m", discussionId: "d", runId: "r", text: "Text", status: "pending" }, "", ["c1"])).toEqual(["c1"]);
  expect(store.snapshot().codeComments).toEqual([]);
  expect(store.review.releaseComments("m")).toEqual([added]);
  expect(store.snapshot().codeComments).toEqual([added]);
  store.addSteer({ id: "n", discussionId: "d", runId: "r", text: "Text", status: "pending" }, "", ["c1"]);
  store.setSteerRead("n", "r");
  expect(store.review.releaseComments("n")).toEqual([]);
  store.close();
});

test("a message names the file, the side, the lines and the revision of each comment", () => {
  const tricky = comment("r", { side: "original", start: 3, end: 3, path: "docs/read me.md", excerpt: "```ts", revision: { head: "0123456789abcdef", version: "fedcba9876543210" }, text: "Keep this.\nAnd why?" });
  expect(renderMessage("Please fix.", [], [comment("r"), tricky])).toBe(`\`a.ts\`, lines 1–2 of the current version in the working tree (repository app, no commit yet, blob v1):

\`\`\`
b
c
\`\`\`

Why?

\`docs/read me.md\`, line 3 of the original version (repository app, HEAD 0123456789, blob fedcba9876):

\`\`\`\`
\`\`\`ts
\`\`\`\`

Keep this.
And why?

---

Please fix.`);
});

test("commands with paths outside of a repository are refused", () => {
  const place = { discussionId: "d", repositoryId: "r" };
  for (const path of ["", "/etc/hosts", "../a", "a/../b", "a//b", "./a", ".git/config", "sub/.GIT/config", "a\0b", 1]) {
    expect(() => parseCommand({ type: "review.file", ...place, path })).toThrow(InvalidCommandError);
    expect(() => parseCommand({ type: "code-comment.save", comment: { ...comment("r"), path } })).toThrow(InvalidCommandError);
  }
  expect(parseCommand({ type: "review.file", ...place, path: "src/.gitignore" })).toMatchObject({ path: "src/.gitignore" });
  expect(parseCommand({ type: "code-comment.save", comment: comment("r") })).toEqual({ type: "code-comment.save", comment: comment("r") });
  for (const wrong of [{ start: 0 }, { end: 0 }, { side: "both" }, { text: " " }, { excerpt: "x".repeat(20_001) }, { isAdded: 1 }, { revision: { head: null } }]) expect(() => parseCommand({ type: "code-comment.save", comment: { ...comment("r"), ...wrong } })).toThrow(InvalidCommandError);
  expect(() => parseCommand({ type: "review.choose", ...place, view: "side", path: null })).toThrow(InvalidCommandError);
  // Only the main process may ask about any folder.
  expect(() => parseCommand({ type: "repository.inspect", path: "/" })).toThrow(InvalidCommandError);
});

test("a sent message can be taken apart again, and nothing of it is lost", () => {
  const quote = { id: "p", discussionId: "d", entryId: "e", start: 0, end: 4, quote: "Half", place: 1, places: 1, text: "Why?" };
  const revision = { head: "0123456789abcdef", version: "fedcba9876543210" };
  const all = [
    comment("r", { path: 'odd `name`\n"here".md', start: 3, end: 3, side: "original", revision, text: "One.\n\nTwo." }),
    comment("r", { repositoryName: "app (old), copy", excerpt: "```ts\n\n````\n\n`b.ts`, line 1 of the original version", text: "Fine" }),
    comment("r", { excerpt: "", text: "Empty line" }),
  ];
  const typed = "Please fix.\n\n---\n\n`a.ts`, line 1 of the original version (repository app, no commit yet, blob v1):\n\n```\nx\n```\n\nMine";
  for (const [passages, words] of [[[], ""], [[], typed], [[quote], typed]] as const) {
    const parts = readCodeComments(renderMessage(words, passages, all))!;
    expect(parts.before).toBe(passages.length === 0 ? "" : renderMessage("", passages));
    expect(parts.text).toBe(words);
    expect(parts.comments).toEqual(all.map(({ path, side, start, end, repositoryName, excerpt, text, revision: { head, version } }) => ({ path, side, start, end, repositoryName, excerpt, text, revision: { head: head && head.slice(0, 10), version: version.slice(0, 10) } })));
  }
  for (const plain of ["", "Just words", renderMessage("Text", [quote]), "`a.ts`, line 1 of the original version", "See `a.ts`, line 1 of the original version (repository app, no commit yet, blob v1):\n\n```\nx\n```\n\nInline"]) expect(readCodeComments(plain)).toBeUndefined();
  expect(readCodeComments('"\\q.ts", line 1 of the original version (repository app, no commit yet, blob v1):\n\n```\nx\n```\n\nTyped')!.comments[0]!.path).toBe('"\\q.ts"');
});

test("a profile from before reviews keeps everything", () => {
  const path = join(folder, "octave.db");
  const before = migrations.slice(0, 11);
  const old = new DatabaseSync(path);
  for (const sql of before) old.exec(sql);
  old.exec(`PRAGMA user_version = ${before.length};
    INSERT INTO projects (id, name, color, position) VALUES ('p', 'P', '#6d5bd0', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'Old', 'p', 0);
    INSERT INTO drafts VALUES ('d', 'half a thought')`);
  old.close();
  const store = new Store(path);
  expect(store.snapshot()).toMatchObject({ projects: [{ id: "p" }], drafts: { d: "half a thought" }, codeComments: [], repositories: [] });
  store.close();
});

test("relative paths of a Brainstorm never leave its own folder", async () => {
  const discussions = join(folder, "projects", octaveProject, "discussions");
  const workspace = join(discussions, diagnostics, "workspace");
  const other = join(discussions, "other", "workspace");
  write(workspace, { "notes/brief.md": "Existing brief", "a.ts": "Local" });
  write(other, { "private.md": "Private" });
  const octave = start();
  try {
    const preview = (path: string) => octave.core.review.read({ type: "review.preview", discussionId: diagnostics, path });
    for (const path of ["notes/brief.md", "./notes/brief.md", join(workspace, "notes/brief.md")]) {
      expect(await preview(path)).toEqual({ type: "text", text: "Existing brief" });
    }
    const repo = app();
    await octave.add(octaveProject, repo);
    expect(await preview("a.ts")).toMatchObject({ text: "Local" });
    expect(await preview(join(repo, "a.ts"))).toMatchObject({ text: "a\n" });
    const secret = join(other, "private.md");
    symlinkSync(secret, join(workspace, "link.md"));
    linkSync(secret, join(workspace, "hard.md"));
    symlinkSync(other, join(workspace, "redirect"));
    for (const path of ["../../other/workspace/private.md", "link.md", "hard.md"]) {
      expect(await preview(path)).toEqual({ type: "absent" });
      expect(await octave.core.review.read({ type: "review.locate", discussionId: diagnostics, path })).toEqual({ status: "missing" });
    }
    expect(await preview("redirect/private.md")).toMatchObject({ type: "unavailable" });
    renameSync(workspace, workspace + "-old");
    symlinkSync(other, workspace);
    expect(await preview("private.md")).toMatchObject({ type: "unavailable" });
  } finally {
    octave.core.close();
  }
});

test("previews resolve unchanged files within the discussion and refuse ambiguous paths", async () => {
  const octave = start();
  try {
    const one = app();
    const two = createRepository(join(folder, "site"), { "a.ts": "other" });
    await octave.add(octaveProject, one, two);
    const preview = (path: string) => octave.core.review.read({ type: "review.preview", discussionId: diagnostics, path });
    expect(await preview("a.ts")).toEqual({ type: "ambiguous" });
    const source = (path: string) => octave.core.review.source({ discussionId: diagnostics, path });
    expect(await source("a.ts")).toEqual({ error: expect.stringContaining("Several") });
    expect(await source("app/a.ts")).toMatchObject({ path: join(one, "a.ts") });
    expect(await source(join(folder, "app/../site/a.ts"))).toMatchObject({ path: join(two, "a.ts") });
    for (const path of [".git/config", "../site/a.ts", "missing.txt"]) expect(await source(path)).toHaveProperty("error");
    expect(await preview("app/a.ts")).toEqual({ type: "text", text: "a\n" });
    expect(await preview(join(two, "a.ts"))).toEqual({ type: "text", text: "other" });
    for (const path of ["../site/a.ts", ".git/config"]) expect(await preview(path)).toEqual({ type: "absent" });
    const other = createRepository(join(folder, "other"), { "b.ts": "unrelated" });
    await octave.add(oes, other);
    expect(await preview("b.ts")).toEqual({ type: "absent" });
    write(one, { "app/a.ts": "nested" });
    for (const path of ["./app/a.ts", "app/a.ts", join(one, "app/a.ts")]) {
      expect(await preview(path)).toEqual({ type: "text", text: "nested" });
    }
    renameSync(one, join(folder, "previous"));
    symlinkSync(other, one);
    expect(await preview("b.ts")).toEqual({ type: "absent" });
  } finally {
    octave.core.close();
  }
});

test("generated pictures are restricted to the discussion's Codex sessions and verified by content", async () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const path = join(folder, ".codex/generated_images", id, "sample.png");
  write(folder, { [path.slice(folder.length + 1)]: Buffer.from("89504e470d0a1a0a", "hex") });
  const legacy = { sessionId: id, runId: "first", started: null, finished: null };
  expect(await generatedImages([legacy], folder)).toEqual([{ path, runId: "first" }]);
  const later = { ...legacy, runId: "later", started: Date.now() + 1000, finished: Date.now() + 2000 };
  expect(await generatedImages([legacy, later], folder)).toEqual([{ path, runId: "first" }]);
  expect(await generatedImages([legacy, { ...legacy, runId: "second" }], folder)).toEqual([{ path, runId: null }]);
  expect(await generatedImages([{ ...legacy, sessionId: "../" }], folder)).toEqual([]);
  expect(await previewFile(path, [], [], folder)).toEqual({ type: "absent" });
  expect(await previewFile(path, [], [id], folder)).toMatchObject({ type: "image", mediaType: "image/png" });
  write(folder, { [path.slice(folder.length + 1)]: "plain text" });
  expect(await previewFile(path, [], [id], folder)).toEqual({ type: "absent" });
});
