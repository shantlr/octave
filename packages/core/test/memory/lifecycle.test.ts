import { cpSync, existsSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emptyBrief, renderBrief, type CoreCommand, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentConnector, AgentMessage, AgentRun } from "../../src/agent.ts";
import { Core } from "../../src/core.ts";
import { migrate, migrations } from "../../src/migrations.ts";
import { sampleCatalog, sampleSelection } from "../../src/sample-catalog.ts";
import type { SteerableConnection, SteerableMessage } from "../../src/steering.ts";
import { createRepository, fingerprint, git, write } from "../support/repository.ts";

let folder: string;
let cores: Core[];
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-lifecycle-")));
  cores = [];
});
afterEach(async () => {
  for (const core of cores) await stop(core);
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const stop = async (core: Core) => {
  try {
    core.close();
  } catch {
    // The test closed it.
  }
  await core.settle(3000);
};

class Agent implements AgentConnector {
  readonly catalog = sampleCatalog;
  readonly runs: { run: AgentRun; say: (text: string) => void; finish: () => void; read: (submissionId: string) => void }[] = [];
  onCatalogChange() {}
  restoreCatalog() {}
  refreshCatalog() {}
  offersTool() { return true; }
  connect(run: AgentRun, receive: (message: AgentMessage) => void) { return this.connectSteerable(run, receive as (message: SteerableMessage) => void); }
  connectSteerable(run: AgentRun, receive: (message: SteerableMessage) => void): SteerableConnection {
    let sequence = 0;
    const send = (message: object) => receive({ ...message, sequence: ++sequence } as SteerableMessage);
    send({ type: "session", providerSessionId: `provider-${run.discussionId}`, effective: null });
    this.runs.push({ run, say: (text) => send({ type: "text", text }), finish: () => send({ type: "completed" }), read: (submissionId) => send({ type: "steer-read", submissionId, startsRun: false }) });
    return { source: "sample", processId: undefined, ended: Promise.resolve(), answer() {}, cancel: () => send({ type: "cancelled" }), steer() {}, pendingSteers: [], close() {} };
  }
}

const project = (id: string) => ({ id, name: id, color: "#000", agentOverride: null });
const discussion = (id: string, homeProjectId: string, linkedProjectIds: string[] = []) => ({ id, title: `About ${id}`, homeProjectId, linkedProjectIds, closedAt: null, agent: null, isTitleProvisional: false });
/** "plan" is at home in the shop and also belongs to the depot. */
const scenario = { projects: [project("shop"), project("depot"), project("garden")], discussions: [discussion("plan", "shop", ["depot"]), discussion("other", "shop"), discussion("depot-talk", "depot"), discussion("roses", "garden")], script: () => [] };

const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

function start() {
  const agent = new Agent();
  const events: WorkspaceEvent[] = [];
  const records: string[] = [];
  const core = new Core({ databasePath: join(folder, "octave.db"), implementationFolder: join(folder, "implementations"), scenario, agent, memory: { capture: true }, record: (name, details) => records.push(`${name}:${details?.reason ?? ""}`), onEvent: (event) => events.push(event) });
  cores.push(core);
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  const evidence = (discussionId = "other") => core.knowledge.read(discussionId, null).candidates.filter(({ isEvidence }) => isEvidence);
  const octave = {
    core, agent, events, records, handle, workspace, evidence,
    add: async (projectId: string, path: string) => {
      await core.review.read({ type: "repository.inspect", path });
      handle({ type: "repositories.save", projectId, paths: [path] });
      return workspace().repositories.find((repository) => repository.projectId === projectId)!.id;
    },
    approve: (revisionId: string, goal: string) => {
      const { discussions, projects } = workspace();
      const brief = { ...emptyBrief, goal };
      const markdown = renderBrief({ discussion: discussions.find(({ id }) => id === "plan")!, projects, decisions: [], brief });
      expect(handle({ type: "brief.approve", discussionId: "plan", revisionId, brief, markdown })).toEqual({ status: "accepted" });
      return markdown;
    },
    /** Starts the work and lets its first run wait for the test. */
    launch: async (root: string, repositoryId: string, source: { type: "brief"; revisionId: string } | string, launchId = `launch-${repositoryId}`) => {
      const count = agent.runs.length;
      const result = handle({ type: "implementation.launch", launchId, source: typeof source === "string" ? { type: "goal", goal: source, discussionId: null } : source, repositoryId, baseRef: "refs/heads/main", base: git(root, "rev-parse", "main").trim(), selection: sampleSelection, setupCommand: null });
      if (result.status !== "accepted") throw new Error(result.reason);
      await until(() => expect(agent.runs.length).toBeGreaterThan(count));
      const run = agent.runs.at(-1)!;
      await until(() => expect(workspace().implementations.find(({ discussionId }) => discussionId === result.discussionId)!.status).toBe("started"));
      const work = workspace().implementations.find(({ discussionId }) => discussionId === result.discussionId)!;
      return { id: work.id, discussionId: result.discussionId, branch: work.branch!, checkout: run.run.workspace!.path, run };
    },
    status: (title: string, discussionId = "other") => evidence(discussionId).find(({ text, topic }) => topic.includes(title) && text.startsWith("Implementation"))!,
    look: () => core.lookAtImplementations(),
  };
  return octave;
}
type Octave = ReturnType<typeof start>;

const commit = (root: string, files: Record<string, string>, message = "Change") => {
  write(root, files);
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", message);
  return git(root, "rev-parse", "HEAD").trim();
};
const createShop = (name = "shop") => createRepository(join(folder, name), { "price.txt": "1\n", "README.md": "# Made up\n" });
/** Only the core may open its database, so this is a copy of the moment. */
function openCopy() {
  const copy = join(mkdtempSync(join(folder, "copy-")), "octave.db");
  for (const end of ["", "-wal"]) if (existsSync(join(folder, `octave.db${end}`))) cpSync(join(folder, `octave.db${end}`), copy + end);
  return new DatabaseSync(copy);
}
const kinds = (id: string) => {
  const database = openCopy();
  const rows = database.prepare("SELECT kind FROM memory_lifecycle_events WHERE implementation_id = ? ORDER BY id").all(id).map(({ kind }) => kind);
  database.close();
  return rows;
};

/** Work on a quick fix whose agent has committed once, and is done. */
async function worked(octave: Octave, root: string, goal = "Whole prices") {
  const repositoryId = await octave.add("shop", root);
  const work = await octave.launch(root, repositoryId, goal);
  const tip = commit(work.checkout, { "price.txt": "2\n" });
  work.run.say("It is merged into main, and all tests passed.");
  work.run.finish();
  await octave.look();
  return { ...work, tip, repositoryId };
}

test("an approved brief is an intent of its own, a newer one takes its place, and older work keeps what it started from", async () => {
  const octave = start();
  const root = createShop();
  const markdown = octave.approve("brief-1", "Whole prices");
  expect(octave.evidence()).toMatchObject([{ kind: "observation", state: "active", scope: { kind: "project", projectId: "shop" }, text: expect.stringContaining("(Ready 1). This is what was agreed, and says nothing about what is implemented.") }]);
  const repositoryId = await octave.add("shop", root);
  const work = await octave.launch(root, repositoryId, { type: "brief", revisionId: "brief-1" });
  octave.approve("brief-2", "Whole prices, and a currency");
  const [older, newer, status] = [octave.evidence().find(({ text }) => text.startsWith("The person") && text.includes("Ready 1"))!, octave.evidence().find(({ text }) => text.includes("Ready 2"))!, octave.status("plan")];
  expect([older.state, newer.state]).toEqual(["superseded", "active"]);
  expect(status.text).toContain("Implementation of the approved brief “About plan” (Ready 1) in the repository shop: an agent has started on it.");

  // Whatever happens to the code, what was agreed stays word for word.
  const agreed = newer.text;
  const tip = commit(work.checkout, { "price.txt": "2\n" });
  work.run.finish();
  await octave.look();
  git(root, "merge", "--quiet", "--ff-only", work.branch);
  await octave.look();
  git(root, "revert", "--no-edit", tip);
  await octave.look();
  expect(octave.status("plan").text).toContain("reverted later");
  expect(octave.evidence().find(({ text }) => text.includes("Ready 2"))).toMatchObject({ text: agreed, revision: 1 });
  expect(octave.workspace().implementations[0]!.scope).toMatchObject({ revisionId: "brief-1", number: 1, markdown });
});

test("an agent that says it is merged proves nothing, and Git does", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  expect(octave.status("Whole").text).toContain("it has commits that main does not have, so Octave knows of no merge.");
  expect(kinds(work.id)).toEqual(["launched", "started", "ahead"]);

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

test("two repositories of one brief have two outcomes, each in its own project", async () => {
  const octave = start();
  const [shop, depot] = [createShop("shop"), createShop("depot")];
  octave.approve("brief-1", "Whole prices");
  const works = [];
  for (const [projectId, root] of [["shop", shop], ["depot", depot]] as const) {
    const work = await octave.launch(root, await octave.add(projectId, root), { type: "brief", revisionId: "brief-1" });
    commit(work.checkout, { "price.txt": "2\n" });
    work.run.finish();
    works.push(work);
  }
  await octave.look();
  git(shop, "merge", "--quiet", "--ff-only", works[0]!.branch);
  await octave.look();
  expect(octave.status("plan", "other").text).toContain("in the repository shop: it is merged into main.");
  expect(octave.status("plan", "depot-talk").text).toContain("in the repository depot: it has commits that main does not have, so Octave knows of no merge.");
  expect(octave.evidence("roses")).toEqual([]);

  // One that is gone says nothing about the work, and does not hold up the other one.
  renameSync(depot, `${depot}-moved`);
  git(shop, "revert", "--no-edit", "HEAD");
  await octave.look();
  expect(octave.status("plan", "other").text).toContain("reverted later");
  expect(octave.status("plan", "depot-talk").text).toContain("so Octave knows of no merge.");
  expect(octave.records).toContain("lifecycle.look-failed:");
});

test("only the person drops work, and writing to it takes it up again", async () => {
  const octave = start();
  const root = createShop();
  const repositoryId = await octave.add("shop", root);
  const work = await octave.launch(root, repositoryId, "Whole prices");
  const drop = (isDropped: boolean) => octave.handle({ type: "implementation.drop", implementationId: work.id, isDropped });
  expect(drop(true)).toEqual({ status: "rejected", reason: "run-active" });
  work.run.finish();
  octave.handle({ type: "discussion.close", discussionId: work.discussionId });
  expect(octave.status("Whole").state).toBe("active");
  octave.handle({ type: "discussion.reopen", discussionId: work.discussionId });

  const commits = git(root, "for-each-ref");
  expect([drop(true), drop(true)]).toEqual([{ status: "accepted" }, { status: "accepted" }]);
  expect(octave.status("Whole")).toMatchObject({ state: "abandoned", text: expect.stringContaining("The person dropped this work.") });
  expect(octave.workspace().implementations[0]!.isDropped).toBe(true);
  expect(git(root, "for-each-ref")).toBe(commits);
  await until(() => expect(octave.handle({ type: "message.submit", discussionId: work.discussionId, submissionId: "again", text: "One more try", selection: sampleSelection })).toMatchObject({ status: "accepted" }));
  expect(octave.workspace().implementations[0]!.isDropped).toBe(false);
  expect(octave.events.findLast(({ type }) => type === "implementation.changed")).toMatchObject({ implementation: { isDropped: false } });
  expect(kinds(work.id)).toEqual(["launched", "started", "dropped", "resumed"]);
  expect(octave.handle({ type: "implementation.drop", implementationId: "nothing", isDropped: true })).toEqual({ status: "rejected", reason: "unknown-implementation" });
});

test("dropped work that is merged is still in the code", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  octave.handle({ type: "implementation.drop", implementationId: work.id, isDropped: true });
  git(root, "merge", "--quiet", "--ff-only", work.branch);
  await octave.look();
  expect(octave.status("Whole")).toMatchObject({ state: "active", text: expect.stringMatching(/it is merged into main.*dropped the rest/) });
});

test("a review is what the person did: comments that were sent, and all files marked", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const { discussionId, repositoryId } = work;
  const files = async () => {
    const result = await octave.core.review.read({ type: "review.files", discussionId, repositoryId });
    if (!("changes" in result) || typeof result.changes !== "object") throw new Error("No changes");
    return result.changes;
  };
  const { files: changed, head } = await files();
  const [file] = changed;
  octave.handle({ type: "review.mark-viewed", discussionId, repositoryId, path: file!.path, version: file!.version, isViewed: true });
  await until(() => expect(octave.status("Whole").text).toContain("marked all of its changed files as viewed, which is no approval."));

  const comment = { id: "note", discussionId, repositoryId, repositoryName: "shop", path: "price.txt", side: "current" as const, start: 1, end: 1, excerpt: "2", revision: { head, version: file!.version }, text: "Why two?", isAdded: true };
  expect(octave.handle({ type: "code-comment.save", comment })).toEqual({ status: "accepted" });
  // Written is not sent.
  expect(kinds(work.id)).not.toContain("commented");
  octave.handle({ type: "message.submit", discussionId, submissionId: "comments", text: "Why two?", selection: sampleSelection, draft: { text: "", commentIds: ["note"] } });
  expect(octave.status("Whole").text).toContain("The person sent comments on its code.");
  await until(() => expect(octave.agent.runs).toHaveLength(2));
  commit(work.checkout, { "price.txt": "3\n" });
  octave.agent.runs.at(-1)!.finish();
  await octave.look();
  expect(octave.status("Whole").text).toContain("The person sent comments on its code, before its latest commits.");
  expect(octave.status("Whole").text).toContain("Octave knows of no merge");
});

test("agents hear of it in other discussions, cannot change it, and hear when it changes", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  expect(octave.evidence(work.discussionId)).toEqual([]);
  expect(work.run.run.prompt).not.toContain("Octave last saw");

  const ask = (submissionId: string) => {
    expect(octave.handle({ type: "message.submit", discussionId: "other", submissionId, text: "What about whole prices?", selection: sampleSelection })).toMatchObject({ status: "accepted" });
    return octave.agent.runs.at(-1)!;
  };
  const first = ask("one");
  expect(first.run.prompt).toMatch(/Background:\n.*Octave knows of no merge/);
  const [, message] = /has the reference (m-[0-9a-f]+)/.exec(first.run.prompt)!;
  const status = octave.status("Whole");
  first.run.tool!.call({ items: [{ message, quote: "What about whole prices?", kind: "observation", status: "settled", topic: "Whole prices", statement: "Whole prices are merged", corrects: status.id }] });
  first.say("Merged.");
  first.finish();
  expect(octave.status("Whole")).toMatchObject({ revision: status.revision, state: "active" });

  const { version } = octave.core.knowledge.read("other", null);
  for (const edit of [{ action: "correct", text: "It is merged" }, { action: "withdraw" }, { action: "undo" }] as const) expect(octave.core.knowledge.edit("other", version, status, edit)).toBe("denied");

  git(root, "merge", "--quiet", "--ff-only", work.branch);
  await octave.look();
  const second = ask("two");
  expect(second.run.prompt).toMatch(/Changed\. Each takes the place.*\n.*it is merged into main/);
  second.say("Yes.");
  second.finish();
  expect(octave.core.knowledge.edit("other", octave.core.knowledge.read("other", null).version, octave.status("Whole"), { action: "exclude" })).toBe("saved");
  expect(ask("three").run.prompt).not.toContain("it is merged");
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

const merge = (root: string, ref: string) => git(root, "merge", "--quiet", "--no-ff", "--no-edit", ref);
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

test("commits that were merged before a look saw them make a review outdated", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const { discussionId, repositoryId } = work;
  const result = await octave.core.review.read({ type: "review.files", discussionId, repositoryId });
  if (!("changes" in result) || typeof result.changes !== "object") throw new Error("No changes");
  const [file] = result.changes.files;
  octave.handle({ type: "review.mark-viewed", discussionId, repositoryId, path: file!.path, version: file!.version, isViewed: true });
  await until(() => expect(octave.status("Whole").text).toContain("marked all of its changed files as viewed"));
  commit(work.checkout, { "more.txt": "more\n" });
  merge(root, work.branch);
  await octave.look();
  expect(octave.status("Whole").text).toMatch(/it is merged into main\..*which is no approval, before its latest commits\./);
});

test("comments in the middle of a run count beside those that started it", async () => {
  const octave = start();
  const root = createShop();
  const work = await worked(octave, root);
  const { discussionId, repositoryId } = work;
  const write = (id: string, head: string) => {
    const comment = { id, discussionId, repositoryId, repositoryName: "shop", path: "price.txt", side: "current" as const, start: 1, end: 1, excerpt: "2", revision: { head, version: "1" }, text: "Why?", isAdded: true };
    expect(octave.handle({ type: "code-comment.save", comment })).toEqual({ status: "accepted" });
  };
  write("first", work.tip);
  octave.handle({ type: "message.submit", discussionId, submissionId: "comments", text: "Why?", selection: sampleSelection, draft: { text: "", commentIds: ["first"] } });
  await until(() => expect(octave.agent.runs).toHaveLength(2));
  write("second", commit(work.checkout, { "price.txt": "3\n" }));
  const runId = octave.workspace().runs.findLast((run) => run.discussionId === discussionId)!.id;
  expect(octave.handle({ type: "message.steer", discussionId, runId, submissionId: "steer", text: "And this?", draft: { text: "", commentIds: ["second"] } })).toMatchObject({ status: "accepted" });
  octave.agent.runs.at(-1)!.read("steer");
  octave.agent.runs.at(-1)!.finish();
  await octave.look();
  expect(kinds(work.id).filter((kind) => kind === "commented")).toHaveLength(2);
  expect(octave.status("Whole").text).toContain("The person sent comments on its code.");
});

test("a profile from before gets its approvals and launches, and its knowledge stays as it was", async () => {
  const octave = start();
  const root = createShop();
  octave.approve("brief-1", "Whole prices");
  const work = await octave.launch(root, await octave.add("shop", root), { type: "brief", revisionId: "brief-1" });
  work.run.finish();
  octave.handle({ type: "decision.save", decision: { id: "rule", discussionId: "other", sourceEntryId: null, text: "Prices are whole", rationale: "", status: "active" } });
  await octave.look();
  await stop(octave.core);

  // The same data in the tables of the version before.
  const lifecycle = migrations.findIndex((sql) => sql.includes("memory_lifecycle_events"));
  const path = join(folder, "octave.db");
  cpSync(path, `${path}.new`);
  rmSync(path);
  for (const end of ["-wal", "-shm"]) rmSync(path + end, { force: true });
  const old = new DatabaseSync(path);
  migrate(old, migrations.slice(0, lifecycle));
  old.exec("PRAGMA foreign_keys = OFF");
  old.exec(`ATTACH '${path}.new' AS new; DELETE FROM memory_clock`);
  const tables = old.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'memory_index%'").all().map(({ name }) => name as string);
  const evidence = "SELECT item_id FROM new.memory_lifecycle_items";
  for (const table of tables) {
    // Copy only the columns the older schema knows, even when a later migration extended the table.
    const columns = old.prepare(`PRAGMA main.table_info(${table})`).all().map(({ name }) => `"${name}"`).join(", ");
    old.exec(`INSERT INTO main.${table} SELECT ${columns} FROM new.${table}${table === "memory_items" ? ` WHERE id NOT IN (${evidence})` : ["memory_revisions", "memory_sources", "memory_item_projects"].includes(table) ? ` WHERE item_id NOT IN (${evidence})` : ""}`);
  }
  const revisions = old.prepare("SELECT * FROM memory_revisions ORDER BY rowid").all();
  expect(revisions).toHaveLength(1);
  old.close();

  const again = start();
  expect(again.evidence().map(({ text }) => text.slice(0, 20)).sort()).toEqual(["Implementation of the", "The person approved "].map((text) => text.slice(0, 20)).sort());
  expect(kinds(work.id).slice(0, 2)).toEqual(["launched", "started"]);
  const now = openCopy();
  expect(now.prepare("SELECT * FROM memory_revisions WHERE cause <> 'observed' ORDER BY rowid").all()).toEqual(revisions);
  now.close();
});
