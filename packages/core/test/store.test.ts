import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { StartupError } from "../src/errors.ts";
import { migrate, migrations } from "../src/migrations.ts";
import { Store } from "../src/store.ts";

let folder: string;
let path: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-store-"));
  path = join(folder, "octave.db");
});
afterEach(() => rmSync(folder, { recursive: true }));

const project = { id: "p", name: "Project", color: "#000", agentOverride: null };
const discussion = { id: "d", title: "Discussion", isTitleProvisional: false, homeProjectId: "p", linkedProjectIds: [], closedAt: null, agent: null };

function createStore() {
  const store = new Store(path);
  store.addProject(project, 0);
  store.addDiscussion(discussion);
  store.saveDraft("d", "kept");
  return store;
}

function codeOf(work: () => unknown) {
  try {
    work();
  } catch (error) {
    if (error instanceof StartupError) return error.code;
    throw error;
  }
  return undefined;
}

test("a new database reopens with its data", () => {
  createStore().close();
  const store = new Store(path);
  expect(store.snapshot()).toMatchObject({ projects: [project], discussions: [discussion], drafts: { d: "kept" } });
  store.close();
});

test("a failed migration changes nothing, and the previous version still opens", () => {
  createStore().close();
  const failing = [...migrations, "CREATE TABLE half_done (id TEXT); DELETE FROM drafts; INSERT INTO missing_table VALUES (1)"];
  expect(codeOf(() => new Store(path, failing))).toBe("migration-failed");

  const database = new DatabaseSync(path);
  expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: migrations.length });
  expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'half_done'").get()).toBeUndefined();
  database.close();

  const store = new Store(path);
  expect(store.snapshot().drafts).toEqual({ d: "kept" });
  store.close();
});

test("a profile from the first version upgrades and keeps its data", () => {
  const database = new DatabaseSync(path);
  database.exec(`${migrations[0]}; PRAGMA user_version = 1; INSERT INTO projects VALUES ('p', 'Project', '#000', 0)`);
  database.close();
  const store = new Store(path);
  store.saveSidebarWidth(300);
  expect(store.snapshot()).toMatchObject({ projects: [project], sidebarWidth: 300, commitDetailsWidth: null, filePaneWidths: { pane: null, tree: 200 } });
  store.saveCommitDetailsWidth(420);
  store.saveCommitDetailsWidth(480);
  store.saveFilePaneWidth("tree", 260);
  store.saveFilePaneWidth("pane", 500);
  store.saveFilePaneWidth("pane", 640);
  store.close();
  const again = new Store(path);
  expect(again.snapshot()).toMatchObject({ sidebarWidth: 300, commitDetailsWidth: 480, filePaneWidths: { pane: 640, tree: 260 } });
  again.close();
});

test("a database of main before the runners gets their tables", () => {
  // Main had 59 migrations by then. A version means the same migrations on every branch only when new ones go after them.
  expect(migrations[58]).toContain("ALTER TABLE agent_sessions ADD COLUMN inventory");
  const before = new Store(path, migrations.slice(0, 59));
  before.close();
  const store = new Store(path);
  expect(store.snapshot()).toMatchObject({ runners: [], runnerPreferences: [] });
  store.close();
  const database = new DatabaseSync(path);
  expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: migrations.length });
  expect(database.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE name IN ('discussion_runners', 'discussion_sources')").get()).toEqual({ count: 2 });
  database.close();
});

test("unsent prompts stay when ideas get a draft", () => {
  const before = migrations.findIndex((sql) => sql.includes("new_prompt_drafts"));
  const old = new Store(path, migrations.slice(0, before));
  old.addProject(project, 0);
  old.addDiscussion(discussion);
  const places = [{ type: "discussion", projectId: "p" }, { type: "quick-fix", projectId: "p", discussionId: null }, { type: "quick-fix", projectId: "p", discussionId: "d" }] as const;
  places.forEach((place, index) => old.savePrompt(place, `Text ${index}`));
  old.close();
  const store = new Store(path);
  expect(places.map((place) => store.prompt(place))).toEqual(["Text 0", "Text 1", "Text 2"]);
  const idea = { type: "idea", projectId: "p" } as const;
  store.savePrompt(idea, "Earlier");
  store.savePrompt(idea, "Idea");
  expect(store.prompt(idea)).toBe("Idea");
  store.close();
});

test("only migrations that are new to a database run", () => {
  createStore().close();
  const next = [...migrations, "ALTER TABLE discussions ADD COLUMN remark TEXT"];
  new Store(path, next).close();
  new Store(path, next).close();
  expect(codeOf(() => new Store(path))).toBe("database-newer-than-app");
});

test("a second writer is refused until the first one closes", () => {
  const first = createStore();
  expect(codeOf(() => new Store(path))).toBe("database-in-use");
  first.close();
  new Store(path).close();
});

test("a populated M0 profile keeps its conversation, and its links between records hold", () => {
  const database = new DatabaseSync(path);
  database.exec(`${migrations[0]}; ${migrations[1]}; PRAGMA user_version = 2;
    INSERT INTO projects VALUES ('p', 'Project', '#000', 0), ('q', 'Other', '#111', 1);
    INSERT INTO discussions VALUES ('d', 'Discussion', 'p', 0);
    INSERT INTO discussion_links VALUES ('d', 'q');
    INSERT INTO drafts VALUES ('d', 'half a thought');
    INSERT INTO runs VALUES ('r1', 'd', 'submission-oes-checkout', 'c1', 'completed', 3), ('r2', 'd', 's2', 'c2', 'waiting', 2);
    INSERT INTO entries VALUES (1, 'e1', 'd', 'r1', 'user', 'Question'), (2, 'e2', 'd', 'r1', 'agent', 'Answer'), (3, 'e3', 'd', 'r2', 'user', 'Next');
    INSERT INTO permission_requests VALUES ('q1', 'r2', 'd', 'Run', 'pnpm test', 'pending');
    INSERT INTO window_settings VALUES (1, 300)`);
  database.close();

  const store = new Store(path);
  expect(store.snapshot()).toMatchObject({
    projects: [{ id: "p" }, { id: "q" }],
    discussions: [{ id: "d", linkedProjectIds: ["q"] }],
    entries: [{ text: "Question" }, { text: "Answer" }, { text: "Next" }],
    runs: [{ id: "r1", status: "completed", agent: { backendId: "sample" } }, { id: "r2", status: "waiting" }],
    requests: [{ id: "q1", status: "pending" }],
    drafts: { d: "half a thought" },
    sidebarWidth: 300,
  });
  store.setRunStatus("r2", "stopping");
  expect(store.liveRunRefs()).toHaveLength(1);
  expect(() => store.addEntry({ id: "e4", discussionId: "d", runId: "missing", role: "user", text: "" })).toThrow();
  store.close();
});

test("decisions marked on a message keep that message and their order after the upgrade", () => {
  new Store(path, migrations.slice(0, 3)).close();
  const database = new DatabaseSync(path);
  database.exec(`INSERT INTO projects (id, name, color, position) VALUES ('p', 'Project', '#000', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'Discussion', 'p', 0);
    INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, last_sequence, origin, agent) VALUES ('r', 'd', 's', 'c', 'completed', 1, 'user', '{"backendId":"sample","modelId":null,"thinkingId":null}');
    INSERT INTO entries VALUES (1, 'e', 'd', 'r', 'user', 'Question');
    INSERT INTO decisions VALUES ('z', 'd', 'e', 'First', 'Because', 'active'), ('a', 'd', 'e', 'Second', '', 'withdrawn')`);
  database.close();
  const store = new Store(path);
  expect(store.snapshot().decisions).toEqual([
    { id: "z", discussionId: "d", sourceEntryId: "e", text: "First", rationale: "Because", status: "active" },
    { id: "a", discussionId: "d", sourceEntryId: "e", text: "Second", rationale: "", status: "withdrawn" },
  ]);
  store.close();
});

test("personal upgrades snapshot the previous schema and WAL data once", () => {
  const first = ["CREATE TABLE example(value TEXT); INSERT INTO example VALUES ('original')"];
  const next = [...first, "UPDATE example SET value = 'updated'"];
  new Store(path, first, true).close();
  new Store(path, next, true).close();
  new Store(path, next, true).close();
  const backups = readdirSync(folder).filter((name) => name.endsWith(".bak"));
  expect(backups).toHaveLength(1);
  const old = new DatabaseSync(join(folder, backups[0]!), { readOnly: true });
  try {
    expect(old.prepare("PRAGMA user_version").get()?.["user_version"]).toBe(1);
    expect(old.prepare("SELECT value FROM example").get()?.["value"]).toBe("original");
  } finally {
    old.close();
  }
});

test("links alone never share repositories and unlinking revokes research access", () => {
  const store = createStore();
  store.addProject({ ...project, id: "q" }, 1);
  store.review.setRepositories("p", ["/home-project"]);
  store.review.setRepositories("q", ["/linked-project"]);
  store.setLinks("d", ["q"]);
  expect(store.researchRoots("d")).toEqual(["/home-project"]);
  store.setLinks("d", ["q"], ["q"]);
  store.close();
  const reopened = new Store(path);
  expect(reopened.researchRoots("d")).toEqual(["/home-project", "/linked-project"]);
  expect(reopened.discussionResearch(reopened.findDiscussion("d")!)).toEqual({ researchRoots: ["/home-project", "/linked-project"], homeRootCount: 1 });
  reopened.setLinks("d", [], ["q"]);
  reopened.setLinks("d", ["q"]);
  expect(reopened.researchRoots("d")).toEqual(["/home-project"]);
  reopened.close();
});

test.each(["main", "investigation", "interrupted", "merged investigation", "threads"])("upgrades the %s activity schema without losing records", version => {
  const db = new DatabaseSync(":memory:");
  const first = migrations.findIndex(sql => sql.includes("CREATE TABLE run_activity"));
  const [activity, disabled, threads, events] = migrations.slice(first);
  const old = {
    main: [activity!, disabled!],
    investigation: [events!],
    interrupted: [events!, activity!],
    "merged investigation": [activity!, disabled!, events!],
    threads: [activity!, disabled!, threads!],
  }[version]!;
  const hasEvents = old.includes(events!);
  migrate(db, [...migrations.slice(0, first), ...old]);
  if (!hasEvents) db.exec("INSERT INTO disabled_agents VALUES ('codex')");
  else db.exec("INSERT INTO knowledge_dates VALUES ('sample', 1, 123)");
  migrate(db);
  expect(db.prepare("SELECT activity_count,recorded,context_prefix FROM runs").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM run_activity").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM run_events").all()).toEqual([]);
  expect(db.prepare("SELECT backend_id FROM disabled_agents").all()).toEqual(!hasEvents ? [{ backend_id: "codex" }] : []);
  expect(db.prepare("SELECT at_ms FROM knowledge_dates").all()).toEqual(!hasEvents ? [] : [{ at_ms: 123 }]);
  expect(db.prepare("SELECT focus,question_notes FROM discussions").all()).toEqual([]);
  expect(db.prepare("PRAGMA user_version").get()?.["user_version"]).toBe(migrations.length);
  db.close();
});

test("the pre-merge thread schema gains the main migrations without losing threads or notes", () => {
  const fork = migrations.findIndex(sql => sql.includes("ADD COLUMN outage"));
  const thread = migrations.find(sql => sql.includes("ADD COLUMN question_notes"))!;
  const old = new Store(path, [...migrations.slice(0, fork), thread]);
  old.addProject(project, 0);
  old.addDiscussion(discussion);
  const focus = { mainId: discussion.id, question: "Which label?" };
  old.addDiscussion({ ...discussion, id: "thread", focus });
  old.close();
  const saved = new DatabaseSync(path);
  saved.prepare("UPDATE discussions SET question_notes = ? WHERE id = ?").run(JSON.stringify([{ question: focus.question, text: "Check the menu." }]), discussion.id);
  saved.close();

  const upgraded = new Store(path);
  expect(upgraded.findDiscussion("thread")?.focus).toEqual(focus);
  expect(upgraded.findDiscussion(discussion.id)?.questionNotes).toEqual([{ question: focus.question, text: "Check the menu." }]);
  upgraded.close();
  const db = new DatabaseSync(path);
  expect(db.prepare("SELECT outage, pause, activity_count, recorded, context_prefix FROM runs").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM disabled_agents").all()).toEqual([]);
  expect(db.prepare("PRAGMA user_version").get()?.["user_version"]).toBe(migrations.length);
  db.close();
});

test("requests keep their order, answers and events when Octave can block them", () => {
  const before = migrations.slice(0, migrations.findIndex((sql) => sql.includes("CREATE TABLE new_permission_requests")));
  new Store(path, before).close();
  const old = new DatabaseSync(path);
  old.exec(`INSERT INTO projects (id, name, color, position) VALUES ('p', 'Project', '#000', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'Discussion', 'p', 0);
    INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, last_sequence, origin, agent) VALUES ('r', 'd', 's', 'c', 'waiting', 1, 'user', '{"backendId":"sample","modelId":null,"thinkingId":null}');
    INSERT INTO permission_requests (id, run_id, discussion_id, title, detail, status, session_approval) VALUES ('z', 'r', 'd', 'First', '', 'allowed', 'granted'), ('a', 'r', 'd', 'Second', '', 'pending', 'available')`);
  old.close();
  const store = new Store(path);
  const request = { runId: "r", discussionId: "d", detail: "" };
  store.setRequestStatus("a", "denied", null);
  store.addRequest({ ...request, id: "b", title: "Third", status: "blocked" });
  store.addRequest({ ...request, id: "c", title: "Fourth", status: "pending", outsideSandbox: true });
  expect(store.snapshot().requests.map(({ id, status, sessionApproval, outsideSandbox }) => [id, status, sessionApproval, outsideSandbox])).toEqual([
    ["z", "allowed", "granted", undefined], ["a", "denied", null, undefined], ["b", "blocked", null, undefined], ["c", "pending", null, true],
  ]);
  store.close();
  const db = new DatabaseSync(path);
  expect(db.prepare("SELECT json_extract(detail, '$.id') AS id, json_extract(detail, '$.status') AS status FROM run_events WHERE kind = 'permission'").all().slice(-3))
    .toEqual([{ id: "a", status: "denied" }, { id: "b", status: "blocked" }, { id: "c", status: "pending" }]);
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'requests_by_run'").all()).toHaveLength(1);
  db.close();
});
