import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StartupError } from "../src/errors.ts";
import { migrate, migrations } from "../src/migrations.ts";
import { defaultBudget, nextOctieReset, parseCommand } from "@octave/contracts";
import { OctieRuns } from "../src/octie-runs.ts";
import { LocalCommands } from "../src/runners/command.ts";
import { Store } from "../src/store.ts";
import { stepsBefore } from "./support/database.ts";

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

test("pre-Octie workspaces upgrade and keep template identity separate from project overrides", () => {
  const database = new DatabaseSync(path);
  migrate(database, migrations.slice(0, migrations.findIndex(sql => sql.includes("CREATE TABLE octie_templates"))));
  database.close();
  const store = createStore();
  const template = {
    id: "reader", name: "Scout", instructions: "Review", role: "Reader", read: "Notes", result: "Report",
    schedule: { days: [1], start: "09:00", interval: 0 as const, end: "17:00" },
    model: { backendId: "sample", modelId: "brief", thinkingId: null },
  };
  expect(store.octies({ type: "octies.save", template }).assignments).toEqual([]);
  const assignment = { projectId: "p", templateId: template.id, overrides: { instructions: "Keep" } };
  store.octies({ type: "octies.assign", ...assignment });
  const config = { templateId: template.id, projects: ["p"], combined: true, runner: "local", overrides: { paused: true, cap: 500 } };
  store.octies({ type: "octies.global", config });
  const budget = { ...defaultBudget, zone: "UTC", concurrency: 4 };
  store.octies({ type: "octies.budget", budget });
  const renamed = { ...template, name: "Fern" };
  store.octies({ type: "octies.save", template: renamed });
  store.close();
  const reopened = new Store(path);
  try {
    expect(reopened.octies({ type: "octies.get" })).toEqual({ templates: [renamed], assignments: [assignment], globals: [config], budget });
    expect(reopened.draft("d")).toBe("kept");
  } finally { reopened.close(); }
});

test("oldest missed times survive reopening, while open, disabled and unprepared scopes stay out", () => {
  const clock = vi.spyOn(Date,"now").mockReturnValue(new Date(2026,0,5,7).getTime());
  let store = createStore();
  try {
    for (const hour of [12,10,9,11,8]) {
      const id = String(hour);
      const schedule = { days:[1,2,3,4,5], start:id.padStart(2,"0")+":00", end:"16:00", interval:0 as const };
      store.octies({ type:"octies.save", template:{ id, name:id, role:"Reader", read:"Notes", instructions:"Review", result:"Report",
        schedule, model:{ backendId:"sample", modelId:"brief", thinkingId:null } } });
      store.octies({ type:"octies.assign", projectId:"p", templateId:id, overrides:{} });
    }
    store.close();
    store = new Store(path);
    const now = new Date(2026,0,5,13).getTime();
    clock.mockReturnValue(now);
    const due = () => store.dueOcties(now,()=>true,new Set(),0,1);
    expect(due().map(s=>s.template.id)).toEqual(["8","9","10"]);
    expect(store.dueOcties(now,()=>false,new Set(),0,1)).toEqual([]);
    expect(store.dueOcties(now,()=>true,new Set(),0,0)).toEqual([]);
    const first = due()[0]!;
    expect(store.dueOcties(now,()=>true,new Set([first.key]),2,1).map(s=>s.template.id)).toEqual(["9"]);
    store.coverOctieThrough(first.key,now);
    for (const paused of [true,false]) store.octies({ type:"octies.assign", projectId:"p", templateId:"9", overrides:{ paused } });
    expect(due().map(s=>s.template.id)).toEqual(["10","11","12"]);
    const next = new Date(2026,0,6,10).getTime();
    expect(store.dueOcties(next,()=>true,new Set(),3,1).map(s=>s.template.id)).toEqual(["10"]);
  } finally { clock.mockRestore(); store.close(); }
});

test("a failed transfer keeps both global scopes eligible and leaves the slot free for other projects",async()=>{
  const clock=vi.spyOn(Date,"now").mockReturnValue(new Date(2026,0,5,8).getTime());
  const store=createStore();
  const sent:string[]=[];
  const prepare=vi.fn(async()=>{});
  prepare.mockResolvedValueOnce().mockRejectedValueOnce(new Error("not reachable"));
  const host=Object.assign(new LocalCommands(folder),{prepareAgent:async(session:string)=>({project:session,workspace:session})});
  const scheduler=new OctieRuns(store,{prepare,resolve:()=>host},work=>{store.transaction(work);},
    id=>{sent.push(id);return false;},()=>false,()=>{throw new Error("unexpected scheduler failure");});
  try {
    store.addProject({...project,id:"q",name:"Field Notes"});
    store.launches.add("Lab","lab");
    const runner=store.launches.machines()[0]!.id;
    store.launches.enable(runner,true);
    const template={id:"review",name:"Scout",role:"Reader",instructions:"Review",read:"Notes",result:"Report",
      model:{backendId:"sample",modelId:"brief",thinkingId:null},schedule:{days:[1],start:"09:00",interval:0 as const,end:"17:00"}};
    store.octies({type:"octies.save",template});
    store.octies({type:"octies.budget",budget:{...defaultBudget,concurrency:1}});
    store.octies({type:"octies.global",config:{templateId:"review",runner,combined:false,projects:["p","q"],overrides:{}}});
    store.octies({type:"octies.assign",projectId:"p",templateId:"review",overrides:{schedule:{...template.schedule,start:"10:00"}}});
    clock.mockReturnValue(new Date(2026,0,5,11).getTime());
    scheduler.tick();
    await vi.waitFor(()=>expect(scheduler.preparing.size).toBe(0));
    expect([...scheduler.problems.values()][0]).toContain("Field Notes");
    expect(store.openOcties().map(d=>d.octie.global)).toEqual([false]);
    clock.mockReturnValue(new Date(2026,0,5,11,1).getTime());
    for (let i=0;i<2;i++) {
      scheduler.tick();
      await vi.waitFor(()=>expect(scheduler.preparing.size).toBe(0));
    }
    const global=store.openOcties().filter(d=>d.octie.global);
    expect(global).toHaveLength(2);
    expect(global.every(d=>d.octie.remoteRoots?.length===1 && d.octie.due===new Date(2026,0,5,9).getTime())).toBe(true);
    expect(sent).toHaveLength(3);
  } finally {scheduler.close();store.close();clock.mockRestore();}
});

test("weekly reset uses the pinned clock across daylight saving changes", () => {
  const budget = { ...defaultBudget, zone: "America/New_York", day: 0, time: "02:30" };
  expect(nextOctieReset(budget, Date.parse("2026-03-08T06:00Z"))).toBe(Date.parse("2026-03-08T07:00Z"));
  budget.time = "01:30";
  expect(nextOctieReset(budget, Date.parse("2026-11-01T05:30Z"))).toBe(Date.parse("2026-11-08T06:30Z"));
});

test("reject fractional and nonpositive catch-up limits and caps", () => {
  for (const n of [0, -1, 0.5, Infinity]) {
    expect(() => parseCommand({ type: "octies.budget", budget: { ...defaultBudget, concurrency: n } })).toThrow();
    expect(() => parseCommand({ type: "octies.assign", projectId: "p", templateId: "t", overrides: { cap: n } })).toThrow();
  }
});

/** For older tables, which the store of today cannot write. */
const sampleRun = `INSERT INTO projects (id, name, color, position) VALUES ('p', 'Project', '#000', 0);
  INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'Discussion', 'p', 0);
  INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, last_sequence, origin, agent) VALUES ('r', 'd', 's', 'c', 'completed', 4, 'user', '{"backendId":"codex","modelId":null,"thinkingId":null}')`;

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
  expect(store.snapshot()).toMatchObject({ projects: [project], sidebarWidth: 300, commitDetailsWidth: null, filePaneWidths: { pane: null, tree: 200 }, experimentPaneWidth: null });
  store.saveCommitDetailsWidth(420);
  store.saveCommitDetailsWidth(480);
  store.saveFilePaneWidth("tree", 260);
  store.saveFilePaneWidth("pane", 500);
  store.saveFilePaneWidth("pane", 640);
  store.saveExperimentPaneWidth(500);
  store.saveExperimentPaneWidth(620);
  store.close();
  const again = new Store(path);
  expect(again.snapshot()).toMatchObject({ sidebarWidth: 300, commitDetailsWidth: 480, filePaneWidths: { pane: 640, tree: 260 }, experimentPaneWidth: 620 });
  again.saveExperimentPaneWidth(null);
  again.close();
  const reset = new Store(path);
  expect(reset.snapshot().experimentPaneWidth).toBeNull();
  reset.close();
});

test("a width of the experiment pane that no pane can have counts as none", () => {
  const store = new Store(path);
  store.saveExperimentPaneWidth(620);
  store.close();
  for (const width of [0, 279, 4097]) {
    const database = new DatabaseSync(path);
    database.prepare("UPDATE experiment_settings SET pane_width = ?").run(width);
    database.close();
    const again = new Store(path);
    expect(again.snapshot().experimentPaneWidth, String(width)).toBeNull();
    again.saveExperimentPaneWidth(620);
    expect(again.snapshot().experimentPaneWidth).toBe(620);
    again.close();
  }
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
    comments: [],
    designs: { directions: [], revisions: [], approvals: [], paneWidth: 620 },
  });
  expect(["r1", "r2"].map((id) => store.findRun(id))).toMatchObject([{ connectionId: "c1", lastSequence: 3 }, { connectionId: "c2", lastSequence: 2 }]);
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
  const [hasActivity, hasDisabled, hasThreads] = [activity!, disabled!, threads!].map(step => old.includes(step));
  db.exec(`${sampleRun}; INSERT INTO entries (id, discussion_id, run_id, role, text) VALUES ('e', 'd', 'r', 'user', 'Question')`);
  if (hasActivity) db.exec("UPDATE runs SET activity_count = 2; INSERT INTO run_activity VALUES (7, 'r', 'z', 'Read', 'completed', 'a.txt'), (8, 'r', 'a', 'Edit', 'failed', 'b.txt')");
  if (hasDisabled) db.exec("INSERT INTO disabled_agents VALUES ('codex')");
  if (hasThreads) db.exec(`UPDATE discussions SET focus = '{"mainId":"m"}', question_notes = '[]'`);
  if (hasEvents) db.exec(`UPDATE runs SET recorded = 1, context_prefix = 'Before'; INSERT INTO knowledge_dates VALUES ('sample', 1, 123);
    INSERT INTO run_events VALUES ('r', 20, 'tool', '{"id":"z"}'), ('r', 10, 'tool', '{"id":"a"}')`);
  migrate(db);
  expect(db.prepare("SELECT id,status,last_sequence,activity_count,recorded,context_prefix FROM runs").all())
    .toEqual([{ id: "r", status: "completed", last_sequence: 4, activity_count: hasActivity ? 2 : null, recorded: hasEvents ? 1 : null, context_prefix: hasEvents ? "Before" : null }]);
  expect(db.prepare("SELECT id,run_id,role,text FROM entries").all()).toEqual([{ id: "e", run_id: "r", role: "user", text: "Question" }]);
  expect(db.prepare("SELECT * FROM run_activity ORDER BY id").all()).toMatchObject(!hasActivity ? [] : [
    { id: 7, run_id: "r", call_id: "z", title: "Read", status: "completed", detail: "a.txt" }, { id: 8, run_id: "r", call_id: "a", title: "Edit", status: "failed", detail: "b.txt" },
  ]);
  expect(db.prepare("SELECT * FROM run_events ORDER BY rowid").all()).toMatchObject(!hasEvents ? [] : [
    { run_id: "r", at_ms: 20, kind: "tool", detail: '{"id":"z"}' }, { run_id: "r", at_ms: 10, kind: "tool", detail: '{"id":"a"}' },
  ]);
  expect(db.prepare("SELECT backend_id FROM disabled_agents").all()).toEqual(hasDisabled ? [{ backend_id: "codex" }] : []);
  expect(db.prepare("SELECT * FROM knowledge_dates").all()).toMatchObject(hasEvents ? [{ item_id: "sample", revision: 1, at_ms: 123 }] : []);
  expect(db.prepare("SELECT id,focus,question_notes FROM discussions").all()).toEqual([{ id: "d", focus: hasThreads ? '{"mainId":"m"}' : null, question_notes: hasThreads ? "[]" : null }]);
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
  saved.exec(`INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, last_sequence, origin, agent) VALUES
      ('z', 'd', 's1', 'c1', 'completed', 4, 'user', '{"backendId":"codex","modelId":null,"thinkingId":null}'), ('a', 'thread', 's2', 'c2', 'failed', 2, 'user', '{"backendId":"codex","modelId":null,"thinkingId":null}');
    INSERT INTO entries (id, discussion_id, run_id, role, text) VALUES ('e1', 'd', 'z', 'user', 'Question'), ('e2', 'thread', 'a', 'user', 'Which one?')`);
  saved.close();

  const upgraded = new Store(path);
  expect(upgraded.findDiscussion("thread")?.focus).toEqual(focus);
  expect(upgraded.findDiscussion(discussion.id)?.questionNotes).toEqual([{ question: focus.question, text: "Check the menu." }]);
  upgraded.close();
  const db = new DatabaseSync(path);
  expect(db.prepare("SELECT id, run_id, text FROM entries ORDER BY position").all()).toEqual([{ id: "e1", run_id: "z", text: "Question" }, { id: "e2", run_id: "a", text: "Which one?" }]);
  const added = { outage: null, pause: null, activity_count: null, recorded: null, context_prefix: null };
  expect(db.prepare("SELECT id, discussion_id, status, last_sequence, outage, pause, activity_count, recorded, context_prefix FROM runs ORDER BY rowid").all()).toEqual([
    { id: "z", discussion_id: "d", status: "completed", last_sequence: 4, ...added }, { id: "a", discussion_id: "thread", status: "failed", last_sequence: 2, ...added },
  ]);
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

test("messages to a working agent keep their words, state and order when others can wait in a queue", () => {
  new Store(path, stepsBefore("CREATE TABLE new_steers")).close();
  const old = new DatabaseSync(path);
  // The names run against the order in which they were sent.
  old.exec(`${sampleRun};
    INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, origin, agent) VALUES ('r2', 'd', 's2', 'c2', 'completed', 'user', '{"backendId":"codex","modelId":null,"thinkingId":null}');
    INSERT INTO steers (id, discussion_id, run_id, text, draft, status, reader_run_id, resolution) VALUES
      ('z', 'd', 'r', '> Noted, unread', 'unread', 'pending', NULL, NULL),
      ('y', 'd', 'r', 'Back, returned', 'returned', 'returned', NULL, NULL),
      ('x', 'd', 'r', 'Maybe, uncertain', 'uncertain', 'uncertain', NULL, NULL),
      ('w', 'd', 'r', 'Seen, read', 'read', 'read', 'r2', NULL),
      ('v', 'd', 'r', 'Gone, resolved', 'resolved', 'returned', NULL, 'discard'),
      ('u', 'd', 'r2', 'Last, unread', 'last', 'pending', NULL, NULL);
    INSERT INTO entries (id, discussion_id, run_id, role, text) VALUES ('e', 'd', 'r', 'agent', 'Noted.');
    INSERT INTO passage_comments (id, discussion_id, entry_id, start_offset, end_offset, quote, place, places, text, steer_id) VALUES ('c', 'd', 'e', 0, 5, 'Noted', 1, 1, 'unread', 'z')`);
  old.close();

  const store = new Store(path);
  const sent = { discussionId: "d", runId: "r" };
  const open = [
    { ...sent, id: "z", text: "> Noted, unread", status: "pending" },
    { ...sent, id: "y", text: "Back, returned", status: "returned" },
    { ...sent, id: "x", text: "Maybe, uncertain", status: "uncertain" },
    { ...sent, id: "u", text: "Last, unread", status: "pending", runId: "r2" },
  ];
  expect(store.snapshot().steers).toEqual(open);
  expect(["z", "y", "x", "w", "v", "u"].map((id) => store.findSteer(id)).map((steer) => [steer?.draft, steer?.status, steer?.readerRunId, steer?.resolution, steer?.selection])).toEqual([
    ["unread", "pending", null, null, null], ["returned", "returned", null, null, null], ["uncertain", "uncertain", null, null, null],
    ["read", "read", "r2", null, null], ["resolved", "returned", null, "discard", null], ["last", "pending", null, null, null],
  ]);
  // The comment stays with its message, and comes back with it.
  expect(store.snapshot().comments).toEqual([]);
  expect(store.releaseComments("z")).toMatchObject([{ id: "c", text: "unread" }]);
  store.close();
});
