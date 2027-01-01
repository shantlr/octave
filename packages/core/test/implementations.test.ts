import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { designReference, emptyBrief, renderBrief, type LaunchRequest } from "@octave/contracts";
import { expect, test } from "vitest";
import { sampleSelection } from "../src/sample-catalog.ts";
import { createRepository, fingerprint, git, write } from "./support/repository.ts";
import { app, diagnostics, folder, idOf, octaveProject, oes, otherSelection, prepared, reaches, start, until } from "./support/implementations.ts";

test("project setup replaces repository history only on an explicit edit, including clear", async () => {
  const { octave, root, repositoryId, look, request } = await prepared();
  const path = createRepository(join(folder, "second"), {});
  await octave.core.review.read({ type: "repository.inspect", path });
  octave.handle({ type: "repositories.save", projectId: octaveProject, paths: [root, path] });
  const second = octave.workspace().repositories.find(repo => repo.path === path)!.id;
  const other = await octave.add(oes, createRepository(join(folder, "other"), {}));
  idOf(octave.launch(request({ setupCommand: "echo legacy" })));
  const commands = () => Promise.all([repositoryId, second, other].map(async id => (await look(id)).setupCommand));
  const { name, color, agentOverride } = octave.workspace().projects.find(p => p.id === octaveProject)!;
  const save = (setupCommand?: string) => expect(octave.handle({
    type: "project.update", projectId: octaveProject, name, color, agentOverride,
    ...(setupCommand !== undefined && { setupCommand }),
  })).toMatchObject({ status: "accepted" });
  save();
  expect(await commands()).toEqual(["echo legacy", null, null]);
  save("echo project");
  save();
  expect(await commands()).toEqual(["echo project", "echo project", null]);
  save("");
  expect(await commands()).toEqual([null, null, null]);
});

test("setup suggestions read scripts as data and tolerate missing or malformed manifests", async () => {
  const { octave, repositoryId, root } = await prepared();
  const read = () => octave.core.readImplementation({ type: "implementation.suggestions", repositoryId });
  expect(await read()).toEqual([]);
  writeFileSync(join(root, "package.json"), "{");
  expect(await read()).toEqual([]);
  writeFileSync(join(root, "package.json"), JSON.stringify({ packageManager: "yarn@4", scripts: {
    install: "touch unexpected", "test:ui": "true", "-v": "true", "x;touch unexpected": "true",
  } }));
  expect(await read()).toEqual([
    { command: "yarn install", script: null },
    { command: "yarn run install", script: "install" },
    { command: "yarn run test:ui", script: "test:ui" },
  ]);
  expect(existsSync(join(root, "unexpected"))).toBe(false);
  // mise prefers this one as well.
  writeFileSync(join(root, "package.json"), JSON.stringify({ packageManager: "yarn@4", devEngines: { packageManager: { name: "pnpm", version: "^11" } } }));
  expect(await read()).toEqual([{ command: "pnpm install", script: null }]);
  writeFileSync(join(root, "package.json"), "{}");
  expect(await read()).toEqual([{ command: "npm install", script: null, isGuess: true }]);
  writeFileSync(join(root, "bun.lock"), "");
  expect(await read()).toEqual([{ command: "bun install", script: null }]);
  writeFileSync(join(root, "yarn.lock"), "");
  expect(await read()).toEqual([{ command: "npm install", script: null, isGuess: true }]);
});

test("shows what a launch starts from, and that edits stay out", async () => {
  const { look, root, repositoryId, octave } = await prepared();
  git(root, "branch", "older");
  write(root, { "price.txt": "11\n", "new.txt": "new\n" });
  const { branches, editedFiles, setupCommand } = await look(repositoryId);
  expect(branches.map(({ name, isCurrent }) => [name, isCurrent]).sort()).toEqual([["main", true], ["older", false]]);
  expect(branches[0]).toMatchObject({ commit: git(root, "rev-parse", "HEAD").trim(), subject: "Start" });
  expect([editedFiles, setupCommand]).toEqual([2, null]);
  expect(await octave.core.readImplementation({ type: "implementation.look", repositoryId: "other" })).toEqual({ status: "rejected", reason: "unknown-repository" });
});

test("an approved brief goes to an agent in a checkout of its own, and the original stays as it is", async () => {
  const { octave, root, request, crew } = await prepared();
  const brief = { ...emptyBrief, goal: "Lower the price" };
  const { discussions, projects } = octave.workspace();
  const discussion = discussions.find(({ id }) => id === diagnostics)!;
  const markdown = renderBrief({ discussion, projects, decisions: [], brief });
  expect(octave.handle({ type: "brief.approve", discussionId: diagnostics, revisionId: "brief-1", brief, markdown })).toMatchObject({ status: "accepted" });
  // Approving alone starts nothing.
  expect(octave.workspace().implementations).toEqual([]);

  write(root, { "price.txt": "my own edit\n", "mine.txt": "mine\n" });
  const before = fingerprint(root);
  const discussionId = idOf(octave.launch(request({ source: { type: "brief", revisionId: "brief-1" } })));
  // Saved with everything that it needs, before anything happened on the disk.
  expect(octave.found(discussionId)).toMatchObject({ status: "preparing", planningDiscussionId: diagnostics, scope: { type: "brief", revisionId: "brief-1", number: 1, markdown }, baseRef: "refs/heads/main", branch: null, agent: sampleSelection });
  await reaches(octave, discussionId, "started");
  await until(() => expect(crew.workers).toHaveLength(1));

  const [worker] = crew.workers;
  const { branch } = octave.found(discussionId);
  expect(worker!.folder.startsWith(join(folder, "implementations", "checkouts"))).toBe(true);
  expect(worker!.run.workspace!.gitFolders).toHaveLength(4);
  expect(worker!.run.prompt).toContain(markdown.trim());
  expect(worker!.run.prompt).toContain(`branch ${branch}`);
  expect(octave.workspace().entries.filter((entry) => entry.discussionId === discussionId).map(({ text }) => text)).toEqual([`Implement the approved brief “${discussion.title}” (Ready 1).`]);
  expect(octave.workspace().discussions.at(-1)).toMatchObject({ id: discussionId, homeProjectId: octaveProject, title: discussion.title });
  expect(readFileSync(join(worker!.folder, "price.txt"), "utf8")).toBe("10\n");
  expect(existsSync(join(worker!.folder, "mine.txt"))).toBe(false);

  writeFileSync(join(worker!.folder, "price.txt"), "9\n");
  worker!.reply();
  // Git adds its branch, objects and its own folder for the worktree. The files, the index and the branch of the person stay.
  const unshared = (entries: Record<string, string>) => Object.fromEntries(Object.entries(entries).filter(([path]) => path !== "" && !/^\.git(\/(objects|worktrees|refs|logs)(\/|$)|$)/.test(path)));
  expect(unshared(fingerprint(root))).toEqual(unshared(before));
  expect(git(root, "rev-parse", "main")).toBe(git(root, "rev-parse", "HEAD"));
  // The planning discussion did not change either.
  expect(octave.workspace().runs.filter((run) => run.discussionId === diagnostics)).toEqual([]);
});

test.each([false, true])("hands the agent the approved HTML before its first turn (blocked path: %s)", async (blocked) => {
  const { octave, request, crew } = await prepared();
  const html = "<main>Approved view</main>";
  octave.handle({ type: "design.add", discussionId: diagnostics, revisionId: "page", title: "Page", html, source: { kind: "paste" }, place: { type: "separate" } });
  octave.handle({ type: "design.approve", approvalId: "mark", revisionId: "page" });
  const design = octave.core.designOf("page")!;
  const brief = { ...emptyBrief, goal: "Build the page", artifacts: [designReference(design, design.label)] };
  const { discussions, projects } = octave.workspace();
  const markdown = renderBrief({ discussion: discussions.find(({ id }) => id === diagnostics)!, projects, decisions: [], brief });
  expect(octave.handle({ type: "brief.approve", discussionId: diagnostics, revisionId: "ready", brief, markdown })).toMatchObject({ status: "accepted" });
  // Studio edits can change the stored HTML without changing the revision ID.
  octave.core.close();
  const database = new DatabaseSync(join(folder, "octave.db"));
  database.exec("UPDATE design_revisions SET html = '<main>Changed</main>' WHERE id = 'page'");
  database.close();

  const reopened = start(crew);
  const discussionId = idOf(reopened.launch(request({ source: { type: "brief", revisionId: "ready" }, setupCommand: blocked ? "ln -s . .octave" : null })));
  await reaches(reopened, discussionId, "started");
  await until(() => expect(crew.workers).toHaveLength(1));
  const worker = crew.workers[0]!;
  const path = ".octave/mockups/approved.html";
  expect(worker.run.prompt).toContain(path);
  expect(worker.run.prompt).toContain("Explicitly report");
  if (blocked) {
    expect(worker.run.prompt).toContain("could not export");
    expect(existsSync(join(worker.folder, "mockups"))).toBe(false);
  } else {
    expect(worker.run.prompt).toContain("Inspect it before implementing");
    expect(worker.run.prompt).toContain("Compare the finished UI");
    expect(readFileSync(join(worker.folder, path), "utf8")).toBe(html);
    expect(git(worker.folder, "check-ignore", path).trim()).toBe(path);
    expect(git(worker.folder, "status", "--porcelain")).toBe("");
  }
  worker.reply();
});

test("a launch clears the prompt that it came from, a refused one keeps it, and newer words stay", async () => {
  const { octave, request, crew } = await prepared();
  const place = { type: "quick-fix", projectId: octaveProject, discussionId: diagnostics } as const;
  const other = { ...place, discussionId: null };
  const goal = " Lower the price\n";
  const launch = (launchId: string, more = {}) => octave.handle({ type: "implementation.launch", ...request({ launchId, source: { type: "goal", goal: goal.trim(), discussionId: diagnostics }, ...more }), prompt: { place, text: goal } });
  const text = (at: typeof place | typeof other = place) => octave.handle({ type: "prompt.get", place: at });
  for (const at of [place, other]) octave.handle({ type: "prompt.save", place: at, text: goal });

  expect(launch("one", { repositoryId: "missing" })).toMatchObject({ status: "rejected" });
  expect(text()).toEqual({ status: "loaded", text: goal });
  expect(launch("two")).toMatchObject({ status: "accepted", duplicate: false });
  expect(text()).toEqual({ status: "loaded", text: "" });
  expect(text(other)).toEqual({ status: "loaded", text: goal });

  octave.handle({ type: "prompt.save", place, text: "Newer" });
  expect(launch("two")).toMatchObject({ status: "accepted", duplicate: true });
  expect(launch("three")).toMatchObject({ status: "accepted", duplicate: false });
  expect(text()).toEqual({ status: "loaded", text: "Newer" });
  await until(() => expect(crew.workers).toHaveLength(2));
  for (const worker of crew.workers) worker.reply();
});

test("project permissions are captured for each implementation run, including a resumed one", async () => {
  const { octave, request, crew } = await prepared();
  const setAuto = (auto: boolean) => octave.handle({ type: "project.permissions", projectId: octaveProject, auto });
  expect(octave.launch(request({ autoPermissions: true, repositoryId: "missing" }))).toMatchObject({ status: "rejected" });
  expect(octave.workspace().projects.some((project) => project.autoPermissions)).toBe(false);
  const launch = request({ autoPermissions: true });
  const discussionId = idOf(octave.launch(launch));
  expect(octave.workspace().projects.filter((project) => project.autoPermissions).map(({ id }) => id)).toEqual([octaveProject]);
  await until(() => expect(crew.workers).toHaveLength(1));
  expect(setAuto(false)).toMatchObject({ status: "accepted" });
  expect(octave.launch(launch)).toMatchObject({ duplicate: true });
  expect(octave.workspace().projects.some((project) => project.autoPermissions)).toBe(false);
  expect(octave.workspace().runs.find((run) => run.discussionId === discussionId)?.autoPermissions).toBe(true);
  expect(crew.workers[0]!.run.workspace?.autoPermissions).toBe(true);
  const runId = crew.workers[0]!.run.runId;
  octave.handle({ type: "project.permissions", projectId: octaveProject, auto: false, runId });
  await until(() => expect(octave.workspace().runs.find((run) => run.id === runId)).toMatchObject({
    autoPermissions: true, permissionChange: "next-run",
  }));
  crew.workers[0]!.reply();
  await until(() => expect(octave.submit(discussionId, "later", "Check the change")).toMatchObject({ status: "accepted" }));
  await until(() => expect(crew.workers).toHaveLength(2));
  expect(crew.workers[1]!.run.workspace?.autoPermissions).toBeFalsy();
  expect(octave.workspace().runs.find((run) => run.submissionId === "later")?.autoPermissions).toBe(false);
  crew.workers[1]!.reply();
});

test("a launch settles nothing new for the memory, and what the person says there later can", async () => {
  const { octave, request, crew } = await prepared({ memory: {} });
  const discussionId = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  const [worker] = crew.workers;
  expect(worker!.run.tool).toBeDefined();
  expect(worker!.run.prompt).not.toContain("octave-reference");
  worker!.reply();
  await reaches(octave, discussionId, "started");
  expect(octave.core.memoryStatus(discussionId).gaps).toEqual([]);

  await until(() => expect(octave.submit(discussionId, "later", "Prices are always whole numbers")).toMatchObject({ status: "accepted" }));
  await until(() => expect(crew.workers).toHaveLength(2));
  const later = crew.workers[1]!;
  const [, message] = /has the reference (m-[0-9a-f]+)/.exec(later.run.prompt)!;
  later.run.tool!.call({ items: [{ message, quote: "Prices are always whole numbers", kind: "decision", status: "settled", topic: "Prices", statement: "Prices are whole numbers" }] });
  later.reply();
  expect(octave.core.knowledge.read(diagnostics, null).candidates.filter(({ isEvidence }) => !isEvidence)).toMatchObject([{ text: "Prices are whole numbers", scope: { kind: "project" } }]);
});

test.each([
  ["Use euros here.", "Use euros here", "project", "discussion"],
  ["Use euros, not dollars, for this change.", "Use euros, not dollars", "project", "discussion"],
  ["For now, always use euros.", "always use euros", "project", "discussion"],
  ["I prefer euros here.", "I prefer euros here", "personal", "discussion"],
  // The rest of the sentence counts, also when the agent left it out. Another sentence does not.
  ["From now on, use euros. Rename the file for this change.", "use euros", "project", "project"],
  ["Rename the file for the whole project. Use euros.", "Use euros", "project", "discussion"],
  ["I prefer short answers.", "I prefer short answers", "personal", "personal"],
] as const)("while something is implemented, “%s” reaches only as far as its own words", async (text, quote, reach, scope) => {
  const { octave, request, crew } = await prepared({ memory: {} });
  const discussionId = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  crew.workers[0]!.reply();
  await reaches(octave, discussionId, "started");
  await until(() => expect(octave.submit(discussionId, "later", text)).toMatchObject({ status: "accepted" }));
  await until(() => expect(crew.workers).toHaveLength(2));
  const later = crew.workers[1]!;
  const [, message] = /has the reference (m-[0-9a-f]+)/.exec(later.run.prompt)!;
  later.run.tool!.call({ items: [{ message, quote, kind: "preference", status: "settled", topic: "Style", statement: quote, reach }] });
  later.reply();
  const settledIn = (id: string) => octave.core.knowledge.read(id, null).candidates.filter(({ isEvidence }) => !isEvidence);
  expect(settledIn(discussionId)).toMatchObject([{ text: quote, scope: { kind: scope } }]);
  expect(settledIn(diagnostics)).toHaveLength(scope === "discussion" ? 0 : 1);
});

test("the same launch twice is one implementation, and another one with its ID is refused", async () => {
  const { octave, request, crew } = await prepared();
  const first = octave.launch(request());
  expect(octave.launch(request())).toEqual({ status: "accepted", discussionId: idOf(first), duplicate: true });
  expect(octave.launch(request({ setupCommand: "true" }))).toEqual({ status: "rejected", reason: "launch-conflict" });
  await reaches(octave, idOf(first), "started");
  expect(octave.launch(request())).toEqual({ status: "accepted", discussionId: idOf(first), duplicate: true });
  await until(() => expect(crew.workers).toHaveLength(1));
  expect(octave.workspace().implementations).toHaveLength(1);
});

test("refuses a launch that cannot be right", async () => {
  const { octave, request } = await prepared();
  const other = await octave.add(oes, createRepository(join(folder, "fares"), {}));
  const refused = (more: Partial<LaunchRequest>) => octave.launch(request(more));
  expect(refused({ source: { type: "brief", revisionId: "none" } })).toEqual({ status: "rejected", reason: "unknown-brief" });
  expect(refused({ repositoryId: "none" })).toEqual({ status: "rejected", reason: "unknown-repository" });
  // The discussion does not belong to that project.
  expect(refused({ repositoryId: other, source: { type: "goal", goal: "x", discussionId: diagnostics } })).toEqual({ status: "rejected", reason: "unknown-repository" });
  expect(refused({ selection: { ...sampleSelection, backendId: "none" } })).toEqual({ status: "rejected", reason: "unknown-backend" });
  expect(octave.workspace().implementations).toEqual([]);
});

test("two implementations of one repository work at the same time, also from two projects", async () => {
  const { octave, request, root, crew } = await prepared();
  // The same checkout in another project has another ID there.
  const second = await octave.add(oes, root);
  const [one, two] = [idOf(octave.launch(request())), idOf(octave.launch(request({ launchId: "launch-2", repositoryId: second })))];
  await Promise.all([reaches(octave, one, "started"), reaches(octave, two, "started")]);
  await until(() => expect(crew.workers).toHaveLength(2));
  const workerOf = (discussionId: string) => crew.workers.find(({ run }) => run.discussionId === discussionId)!;
  expect(workerOf(one).folder).not.toBe(workerOf(two).folder);
  writeFileSync(join(workerOf(one).folder, "price.txt"), "1\n");
  writeFileSync(join(workerOf(two).folder, "src/keep.txt"), "2\n");
  expect((await octave.files(one)).changes.files.map(({ path }) => path)).toEqual(["price.txt"]);
  expect((await octave.files(two)).changes.files.map(({ path }) => path)).toEqual(["src/keep.txt"]);
  expect(git(root, "status", "--porcelain")).toBe("");
});

test("asks again when the branch has moved since it was on screen", async () => {
  const { octave, request, root } = await prepared();
  write(root, { "price.txt": "12\n" });
  git(root, "commit", "--quiet", "--all", "--message", "Next");
  const moved = git(root, "rev-parse", "HEAD").trim();
  const id = idOf(octave.launch(request()));
  await reaches(octave, id, "blocked");
  expect(octave.found(id).issue).toMatchObject({ code: "base-moved", base: moved });
  expect(octave.crew.workers).toEqual([]);
  expect(octave.handle({ type: "implementation.decide", implementationId: octave.found(id).id, choice: "accept-base" })).toEqual({ status: "accepted" });
  await reaches(octave, id, "started");
  expect(octave.found(id).base).toBe(moved);
});

test("discussions work without a place for checkouts", async () => {
  writeFileSync(join(folder, "implementations"), "in the way");
  const octave = start();
  const repositoryId = await octave.add(octaveProject, app());
  const { branches } = await octave.look(repositoryId);
  expect(octave.launch({ launchId: "l", source: { type: "goal", goal: "x", discussionId: null }, repositoryId, baseRef: branches[0]!.ref, base: branches[0]!.commit, selection: sampleSelection, setupCommand: null })).toEqual({ status: "rejected", reason: "storage-unavailable" });
  expect(octave.submit(diagnostics, "s1", "Hello")).toMatchObject({ status: "accepted" });
  expect(octave.crew.workers[0]!.run.workspace).toBeUndefined();
});

test("a changed choice also counts when it is the default of the project", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request({ setupCommand: "exit 1" })));
  await reaches(octave, id, "setup-failed");
  const { projects } = octave.workspace();
  const { name, color } = projects.find((project) => project.id === octaveProject)!;
  const { id: implementationId } = octave.found(id);
  octave.handle({ type: "project.update", projectId: octaveProject, name, color, agentOverride: { selection: null } });
  octave.handle({ type: "discussion.choose-agent", discussionId: id, agent: null });
  octave.handle({ type: "implementation.decide", implementationId, choice: "skip-setup" });
  await reaches(octave, id, "agent-refused");
  expect(octave.found(id).issue?.code).toBe("no-agent");
  octave.handle({ type: "project.update", projectId: octaveProject, name, color, agentOverride: { selection: otherSelection } });
  octave.handle({ type: "implementation.decide", implementationId, choice: "continue" });
  await until(() => expect(crew.workers).toHaveLength(1));
  expect(crew.workers[0]!.run.selection).toEqual(otherSelection);
});

test("a state that Git only passes through does not block for longer than it lasts", async () => {
  const { octave, request, crew } = await prepared();
  const id = idOf(octave.launch(request()));
  await until(() => expect(crew.workers).toHaveLength(1));
  const { folder: checkout } = crew.workers[0]!;
  git(checkout, "checkout", "--quiet", "--detach");
  // While the agent works, this is its own business.
  expect(await octave.core.resolveImplementationWorkspace(id)).toMatchObject({ status: "unavailable", reason: "blocked" });
  expect(octave.found(id).issue).toBeNull();
  crew.workers[0]!.reply();
  await until(() => expect(octave.records.some(({ name }) => name === "workspace.released")).toBe(true));
  await octave.core.resolveImplementationWorkspace(id);
  expect(octave.found(id).issue).not.toBeNull();
  git(checkout, "checkout", "--quiet", octave.found(id).branch!);
  expect(await octave.core.resolveImplementationWorkspace(id)).toMatchObject({ status: "ready" });
  expect(octave.found(id).issue).toBeNull();
});
