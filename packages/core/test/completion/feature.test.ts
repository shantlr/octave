import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { destinationOf, emptyBrief, planRows, renderBrief, type LaunchRequest, type LaunchResult, type Outcome, type Plan } from "@octave/contracts";
import { expect, test } from "vitest";
import type { FeatureStep } from "../../src/features/features.ts";
import { sampleSelection } from "../../src/sample-catalog.ts";
import { fixtureIds } from "../../src/scenarios.ts";
import { databasePath } from "../support/database.ts";
import { createRepository, git, write } from "../support/repository.ts";
import { addRepository, commit, eventually, head, openCore, type Octave } from "./fixture.ts";
import { close, direct, folder, merge, open, opened, parentsOf } from "./setup.ts";

const id = fixtureIds.diagnostics;
const shared = "refs/heads/feature/editor";
const outcome = (name: string, requires: string[] = []): Outcome => ({ id: name, title: name, requires, mockups: [], document: `Update ${name}.ts` });
const diamond = [outcome("editor"), outcome("suggestions"), outcome("review", ["editor", "suggestions"])];

const planOf = (app: Octave) => app.workspace().briefs[id]!.plan!;
const save = (app: Octave, plan: Plan) => app.handle({ type: "brief.save", discussionId: id, brief: { ...emptyBrief, ...app.workspace().briefs[id], plan } }).status;
const branches = (root: string) => git(root, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads").trim().split("\n").filter((line) => !/octave\//.test(line));
const featureOf = (app: Octave) => app.workspace().features.find((feature) => feature.id === id);
const mergeFeature = (app: Octave, ...drafts: string[]) => app.core.handleFeature({ type: "feature.merge", discussionId: id, drafts });
const rowsOf = (app: Octave) => planRows(planOf(app), id, app.workspace().briefWork.revisions, app.workspace().implementations);

async function shop(app = open()) {
  const root = createRepository(join(folder, "shop"), { "price.txt": "12\n" });
  git(root, "config", "user.name", "Person");
  git(root, "config", "user.email", "person@example.com");
  const [repositoryId] = await addRepository(app, root);
  await app.complete({ type: "delivery.save", repositoryId: repositoryId!, delivery: direct });
  return { app, root, repositoryId: repositoryId! };
}

let approvals = 0;
/** What the window does on Handoff and Start. */
async function handoff(app: Octave, repositoryId: string, name: string, more: Partial<LaunchRequest> = {}): Promise<LaunchResult> {
  const { projects, discussions, decisions, briefs } = app.workspace();
  const node = planOf(app).outcomes.find((item) => item.id === name)!;
  const brief = { ...emptyBrief, goal: node.document, agentVersion: briefs[id]!.agentVersion, artifacts: [{ kind: "outcome", id: node.id, label: node.title, revision: null }] };
  const markdown = renderBrief({ discussion: discussions.find((item) => item.id === id)!, projects, decisions, brief });
  const revisionId = `approval-${++approvals}`;
  expect(app.handle({ type: "brief.approve", discussionId: id, revisionId, brief, markdown }).status).toBe("accepted");
  const look = await app.core.readImplementation({ type: "implementation.look", repositoryId });
  if (look.status !== "found") throw new Error(look.reason);
  const ref = destinationOf(planOf(app), featureOf(app));
  const start = look.base.branches.find((branch) => branch.ref === ref) ?? look.base.branches.find((branch) => branch.ref === "refs/heads/main")!;
  return app.core.launch({ type: "implementation.launch", launchId: `launch-${revisionId}`, source: { type: "brief", revisionId }, repositoryId, baseRef: ref, targetRef: ref, base: start.commit, selection: sampleSelection, setupCommand: null, ...more });
}

/** A brief whose agent has answered. */
async function start(app: Octave, repositoryId: string, name: string) {
  const result = await handoff(app, repositoryId, name);
  if (result.status !== "accepted") throw new Error(result.reason);
  const { discussionId } = result;
  await eventually(() => app.found(discussionId).status === "started" && app.released.has(app.found(discussionId).id) && app.workspace().turns.some((turn) => turn.discussionId === discussionId && turn.state === "finished"), "the first turn");
  return { discussionId, checkout: app.agent.runs.find((run) => run.discussionId === discussionId)!.workspace!.path };
}

async function finish(app: Octave, repositoryId: string, name: string, files = { [`${name}.txt`]: "done\n" }) {
  const work = await start(app, repositoryId, name);
  commit(work.checkout, files);
  expect((await merge(app, work.discussionId)).status).toBe("merged");
  return work;
}

test("a planned name changes nothing in Git, and the first of two simultaneous Handoffs creates the branch once", async () => {
  const { app, root, repositoryId } = await shop();
  const before = branches(root);
  const planned = (branch: string): Plan => ({ branch, destination: { kind: "new", repositoryId }, outcomes: diamond });
  expect(save(app, planned("feature/draft"))).toBe("accepted");
  expect(save(app, planned("feature/editor"))).toBe("accepted");
  expect(branches(root)).toEqual(before);
  expect(featureOf(app)).toBeUndefined();

  const results = await Promise.all([handoff(app, repositoryId, "editor"), handoff(app, repositoryId, "suggestions")]);
  expect(results.map(({ status }) => status)).toEqual(["accepted", "accepted"]);
  expect(branches(root)).toEqual([`${shared} ${head(root)}`, ...before]);
  expect(featureOf(app)).toEqual({ id, repositoryId, ref: shared, merge: null });
  expect(app.workspace().implementations.map(({ baseRef, targetRef }) => [baseRef, targetRef])).toEqual([[shared, shared], [shared, shared]]);
  // From here on, its name is fixed.
  expect(save(app, { ...planOf(app), branch: "feature/other" })).toBe("rejected");
}, 60_000);

test("a taken name keeps its branch, which the person can choose instead", async () => {
  const { app, root, repositoryId } = await shop();
  git(root, "checkout", "--quiet", "-b", "feature/editor");
  commit(root, { "theirs.txt": "theirs\n" });
  const theirs = head(root);
  git(root, "checkout", "--quiet", "main");
  const before = branches(root);
  for (const name of ["feature/editor", "Feature/Editor", "feature", "feature/editor/more"]) {
    expect(save(app, { branch: name, destination: { kind: "new", repositoryId }, outcomes: diamond })).toBe("accepted");
    expect(await handoff(app, repositoryId, "editor")).toEqual({ status: "rejected", reason: "branch-taken" });
  }
  expect(save(app, { branch: "feature/gone", destination: { kind: "existing", repositoryId }, outcomes: diamond })).toBe("accepted");
  expect(await handoff(app, repositoryId, "editor")).toEqual({ status: "rejected", reason: "branch-missing" });
  expect(branches(root)).toEqual(before);
  expect([featureOf(app), app.workspace().implementations.length]).toEqual([undefined, 0]);

  expect(save(app, { branch: "feature/editor", destination: { kind: "existing", repositoryId }, outcomes: diamond })).toBe("accepted");
  await start(app, repositoryId, "editor");
  expect(branches(root)).toEqual(before);
  expect(app.workspace().implementations[0]!.base).toBe(theirs);
}, 60_000);

test("only the person settles the name, and a refused launch leaves no branch", async () => {
  const { app, root, repositoryId } = await shop();
  Object.assign(app.agent, { offersTool: () => true, waits: true });
  app.handle({ type: "message.submit", discussionId: id, submissionId: "plan", text: "Plan it", selection: sampleSelection });
  const tool = app.agent.runs.at(-1)!.coordinationTool!;
  const put = (branch: string) => {
    const { version } = JSON.parse(tool.call({}).text);
    return tool.call({ version, plan: { branch, outcomes: diamond, destination: { kind: "new", repositoryId } } });
  };
  expect(JSON.parse(put("feature/editor").text).branchState).toContain("your suggestion");
  expect(planOf(app).destination).toBeUndefined();
  expect(await handoff(app, repositoryId, "editor")).toEqual({ status: "rejected", reason: "branch-unsaved" });

  save(app, { ...planOf(app), destination: { kind: "new", repositoryId } });
  expect(JSON.parse(put("feature/editor").text).branchState).toContain("The person saved feature/editor");
  put("feature/other");
  expect(planOf(app).destination).toBeUndefined();

  save(app, { ...planOf(app), branch: "feature/editor", destination: { kind: "new", repositoryId } });
  const before = branches(root);
  expect(await handoff(app, repositoryId, "editor", { selection: { backendId: "gone", modelId: null, thinkingId: null } })).toMatchObject({ status: "rejected" });
  expect(await handoff(app, repositoryId, "editor", { base: "0".repeat(40) })).toEqual({ status: "rejected", reason: "main-moved" });
  expect(branches(root)).toEqual(before);
  expect(featureOf(app)).toBeUndefined();
  app.agent.open.pop()!();
}, 60_000);

test("two merged briefs go into main while the third stays a draft, which then starts from main", async () => {
  const { app, root, repositoryId } = await shop();
  save(app, { branch: "feature/editor", destination: { kind: "new", repositoryId }, outcomes: diamond });
  expect(await mergeFeature(app)).toEqual({ status: "rejected", reason: "unknown-feature" });
  const editor = await finish(app, repositoryId, "editor");
  const suggestions = await start(app, repositoryId, "suggestions");
  const beginning = head(root, "main");
  // Running, and then waiting for its merge.
  expect(await mergeFeature(app, "review")).toMatchObject({ status: "rejected", reason: "blocked", message: expect.stringContaining("Another implementation") });
  commit(suggestions.checkout, { "suggestions.txt": "done\n" });
  expect(await mergeFeature(app, "review")).toMatchObject({ reason: "blocked" });
  expect(featureOf(app)!.merge).toBeNull();
  expect((await merge(app, suggestions.discussionId)).status).toBe("merged");
  expect(rowsOf(app).map(({ blocked }) => blocked)).toEqual([false, false, false]);

  expect(await mergeFeature(app)).toMatchObject({ reason: "stale" });
  write(root, { "price.txt": "13\n" });
  const refused = await mergeFeature(app, "review");
  expect(refused).toMatchObject({ reason: "blocked", message: expect.stringContaining("not committed") });
  expect(featureOf(app)!.merge).toMatchObject({ status: "failed", issue: { code: "target-dirty" } });
  expect(head(root, "main")).toBe(beginning);

  git(root, "checkout", "--quiet", "--", "price.txt");
  // A second click joins the first.
  expect(await Promise.all([mergeFeature(app, "review"), mergeFeature(app, "review")])).toEqual([{ status: "merged" }, { status: "merged" }]);
  expect(featureOf(app)!.merge).toEqual({ status: "merged", issue: null });
  expect(head(root, "main")).toBe(head(root, shared));
  expect(git(root, "status", "--porcelain")).toBe("");
  expect(git(root, "ls-files").split("\n")).toEqual(expect.arrayContaining(["editor.txt", "suggestions.txt"]));

  // Both parents are only in the shared branch, and the draft is still open to changes.
  const review = { ...diamond[2]!, document: "Review in one window" };
  expect(save(app, { ...planOf(app), outcomes: [...diamond.slice(0, 2), review] })).toBe("accepted");
  await start(app, repositoryId, "review");
  expect(app.workspace().implementations.at(-1)).toMatchObject({ baseRef: "refs/heads/main", targetRef: "refs/heads/main", base: head(root, "main") });
  expect(app.found(editor.discussionId).completion).toMatchObject({ status: "merged", targetRef: shared });
}, 90_000);

test("main that moved on gets a merge commit, and a conflict can be settled and tried again", async () => {
  const { app, root, repositoryId } = await shop();
  save(app, { branch: "feature/editor", destination: { kind: "new", repositoryId }, outcomes: [outcome("editor")] });
  await finish(app, repositoryId, "editor", { "price.txt": "20\n" });
  commit(root, { "price.txt": "15\n" });
  const main = head(root, "main");
  expect(await mergeFeature(app)).toMatchObject({ reason: "blocked", message: expect.stringContaining("price.txt") });
  expect(head(root, "main")).toBe(main);
  git(root, "checkout", "--quiet", "feature/editor");
  git(root, "merge", "--quiet", "--strategy-option=ours", "main");
  git(root, "checkout", "--quiet", "main");
  commit(root, { "other.txt": "later\n" });
  const moved = head(root, "main");
  expect(await mergeFeature(app)).toEqual({ status: "merged" });
  expect(parentsOf(root, "main")).toEqual([moved, head(root, shared)]);
  expect(git(root, "show", "main:price.txt")).toBe("20\n");
}, 60_000);

test("a shared branch without the merged work never counts as merged", async () => {
  const { app, root, repositoryId } = await shop();
  save(app, { branch: "feature/editor", destination: { kind: "new", repositoryId }, outcomes: [outcome("editor")] });
  await finish(app, repositoryId, "editor");
  git(root, "update-ref", shared, head(root, "main"));
  expect(await mergeFeature(app)).toMatchObject({ reason: "blocked", message: expect.stringContaining("does not have the merged work") });
  git(root, "update-ref", "-d", shared);
  expect(await mergeFeature(app)).toMatchObject({ reason: "blocked", message: expect.stringContaining("no local branch feature/editor") });
  expect(featureOf(app)!.merge!.status).toBe("failed");
}, 60_000);

/** Ends Octave at a step, as a crash would. */
function openUntil(step: FeatureStep) {
  const app: Octave = openCore(folder, undefined, (reached) => {
    if (reached !== step) return;
    app.core.close();
    throw new Error("stopped");
  });
  opened.push(app);
  return app;
}

test.each(["branch-recorded", "branch-created"] as const)("Octave ends at %s, and the next Handoff goes on from there", async (step) => {
  const { app, root, repositoryId } = await shop(openUntil(step));
  save(app, { branch: "feature/editor", destination: { kind: "new", repositoryId }, outcomes: diamond });
  await expect(handoff(app, repositoryId, "editor")).rejects.toThrow("stopped");
  await close(app);
  const again = open();
  await start(again, repositoryId, "editor");
  expect(featureOf(again)).toMatchObject({ ref: shared });
  expect(again.workspace().implementations).toHaveLength(1);
  expect(head(root, shared)).toBe(head(root, "main"));
}, 60_000);

test.each([["merge-recorded", "failed"], ["main-moved", "merged"]] as const)("Octave ends at %s, and the next start finds out what became of the merge", async (step, status) => {
  const { app, repositoryId } = await shop(openUntil(step));
  save(app, { branch: "feature/editor", destination: { kind: "new", repositoryId }, outcomes: [outcome("editor")] });
  await finish(app, repositoryId, "editor");
  await mergeFeature(app).catch(() => {});
  await close(app);
  const again = open();
  await eventually(() => featureOf(again)!.merge!.status !== "merging", "the recovery");
  expect(featureOf(again)!.merge!.status).toBe(status);
  expect(await mergeFeature(again)).toEqual({ status: "merged" });
}, 60_000);

test("a plan from before this version keeps the branch that its first brief went to", async () => {
  const { app, root, repositoryId } = await shop();
  save(app, { branch: "feature/editor", destination: { kind: "new", repositoryId }, outcomes: diamond });
  await finish(app, repositoryId, "editor");
  await close(app);
  const database = new DatabaseSync(databasePath(folder));
  database.exec("DELETE FROM feature_branches");
  database.close();
  const again = open();
  expect(featureOf(again)).toEqual({ id, repositoryId, ref: shared, merge: null });
  await finish(again, repositoryId, "suggestions");
  expect(await mergeFeature(again, "review")).toEqual({ status: "merged" });
  expect(head(root, "main")).toBe(head(root, shared));
}, 60_000);

const lookAtFeature = (app: Octave) => app.core.handleFeature({ type: "feature.look", discussionId: id });
let resolutions = 0;
const resolve = (app: Octave) => app.core.handleFeature({ type: "feature.resolve", discussionId: id, launchId: `resolve-${++resolutions}` });
const squash = { ...direct, method: "squash" } as const;

/** One merged brief, and a main that changed the same place. */
async function conflicting() {
  const all = await shop();
  const { app, root, repositoryId } = all;
  save(app, { branch: "feature/editor", destination: { kind: "new", repositoryId }, outcomes: [outcome("editor")] });
  await finish(app, repositoryId, "editor", { "price.txt": "20\n" });
  commit(root, { "price.txt": "15\n" });
  await app.complete({ type: "delivery.save", repositoryId, delivery: squash });
  return all;
}

async function startResolution(app: Octave) {
  const result = await resolve(app);
  if (result.status !== "accepted" || !("discussionId" in result)) throw new Error(JSON.stringify(result));
  const { discussionId } = result;
  await eventually(() => app.found(discussionId).status === "started" && app.released.has(app.found(discussionId).id) && app.workspace().turns.some((turn) => turn.discussionId === discussionId && turn.state === "finished"), "the resolution");
  return { discussionId, run: app.agent.runs.find((run) => run.discussionId === discussionId)! };
}

/** What the agent is asked to do. */
function mergeMain(checkout: string, main: string, price: string) {
  expect(() => git(checkout, "merge", "--quiet", main)).toThrow();
  commit(checkout, { "price.txt": price }, "Merge main");
}

test("a session resolves the conflicts with main, and its merge keeps both parents in a repository that squashes", async () => {
  const { app, root } = await conflicting();
  const main = head(root, "main");
  await lookAtFeature(app);
  expect(featureOf(app)!.merge).toMatchObject({ status: "failed", issue: { code: "conflicts", files: ["price.txt"], count: 1 } });

  Object.assign(app.agent, { offersTool: () => true });
  // A second click finds the first session.
  const [one, two] = await Promise.all([resolve(app), resolve(app)]);
  expect(one).toMatchObject({ status: "accepted" });
  expect(two).toEqual(one);
  const { discussionId, run } = await startResolution(app);
  expect(one).toMatchObject({ discussionId });
  const found = app.found(discussionId);
  expect(found).toMatchObject({ planningDiscussionId: id, baseRef: shared, targetRef: shared, base: head(root, shared), scope: { type: "goal", title: "Resolve conflicts with main", conflict: { commit: main } } });
  expect(found.scope.markdown).toContain(`Merge main \`${main}\` into this branch only.`);
  expect(found.scope.markdown).toContain("Update editor.ts");
  expect(run.prompt).toContain("Never squash or rebase");
  expect(rowsOf(app)).toHaveLength(1);
  expect(run.historyTools?.map(({ name }) => name) ?? []).not.toContain("draft_squash_message");

  mergeMain(run.workspace!.path, main, "25\n");
  expect(await app.preview(discussionId)).toMatchObject({ method: "merge", result: { kind: "fast-forward" }, branches: [shared] });
  expect(await app.complete({ type: "completion.choose-target", discussionId, targetRef: "refs/heads/main" })).toMatchObject({ status: "rejected" });
  expect((await merge(app, discussionId)).status).toBe("merged");
  expect(git(root, "merge-base", "main", shared).trim()).toBe(main);

  await lookAtFeature(app);
  expect(featureOf(app)!.merge).toBeNull();
  commit(root, { "other.txt": "later\n" });
  await lookAtFeature(app);
  expect(featureOf(app)!.merge).toBeNull();
  expect(await mergeFeature(app)).toEqual({ status: "merged" });
  expect(git(root, "show", "main:price.txt")).toBe("25\n");
}, 90_000);

test("a shared branch that moved on meanwhile still gets a merge commit and no squash", async () => {
  const { app, root } = await conflicting();
  const main = head(root, "main");
  const { discussionId, run } = await startResolution(app);
  mergeMain(run.workspace!.path, main, "25\n");
  git(root, "checkout", "--quiet", "feature/editor");
  commit(root, { "other.txt": "later\n" });
  const moved = head(root);
  git(root, "checkout", "--quiet", "main");
  expect((await merge(app, discussionId)).status).toBe("merged");
  expect(app.found(discussionId).completion!.kind).toBe("merge");
  expect(parentsOf(root, shared)).toEqual([moved, head(run.workspace!.path)]);
  expect(await mergeFeature(app)).toEqual({ status: "merged" });
}, 90_000);

test("a dropped session makes room for another one, and conflicts that were settled by hand need none", async () => {
  const { app, root } = await conflicting();
  const first = await startResolution(app);
  expect(app.handle({ type: "implementation.drop", implementationId: app.found(first.discussionId).id, isDropped: true })).toEqual({ status: "accepted" });
  const second = await startResolution(app);
  expect(second.discussionId).not.toBe(first.discussionId);
  app.handle({ type: "implementation.drop", implementationId: app.found(second.discussionId).id, isDropped: true });

  await lookAtFeature(app);
  expect(featureOf(app)!.merge!.status).toBe("failed");
  git(root, "checkout", "--quiet", "feature/editor");
  git(root, "merge", "--quiet", "--strategy-option=ours", "main");
  git(root, "checkout", "--quiet", "main");
  expect(await resolve(app)).toEqual({ status: "rejected", reason: "no-conflict" });
  expect(featureOf(app)!.merge).toBeNull();
}, 90_000);

test("without a model nothing starts, and other reasons stay as they are", async () => {
  const { app, root, repositoryId } = await conflicting();
  const sessions = app.workspace().implementations.length;
  app.handle({ type: "discussion.choose-agent", discussionId: id, agent: null });
  app.handle({ type: "default-agent.save", agent: null });
  expect(await resolve(app)).toEqual({ status: "rejected", reason: "no-agent" });
  expect(app.workspace().implementations).toHaveLength(sessions);

  // Somebody else merges there, so Octave does not speak of conflicts.
  await app.complete({ type: "delivery.save", repositoryId, delivery: { ...squash, mode: "manual" } });
  await lookAtFeature(app);
  expect(featureOf(app)!.merge).toBeNull();
  expect(await mergeFeature(app)).toMatchObject({ message: expect.stringContaining("merged by hand") });
  await lookAtFeature(app);
  expect(featureOf(app)!.merge).toMatchObject({ issue: { code: "manual" } });

  await app.complete({ type: "delivery.save", repositoryId, delivery: squash });
  git(root, "reset", "--quiet", "--hard", "HEAD~1");
  write(root, { "price.txt": "13\n" });
  await mergeFeature(app);
  await lookAtFeature(app);
  expect(featureOf(app)!.merge).toMatchObject({ issue: { code: "target-dirty" } });
}, 60_000);
