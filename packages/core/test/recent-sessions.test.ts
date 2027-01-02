import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CoreCommand, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { briefUpdatesMigration } from "../src/brief/migration.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { migrate, migrations } from "../src/migrations.ts";
import { arrangeRecent, recentSessionsMigration } from "../src/recent-sessions.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { scenarios, type Scenario } from "../src/scenarios.ts";
import { Store } from "../src/store.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "octave-recent-")); });
afterEach(() => rmSync(folder, { recursive: true }));

const script: Scenario["script"] = (run) => run.prompt.includes("Ask me")
  ? [{ type: "permission", title: "Run it", detail: "true", allowed: [{ type: "completed" }], denied: [{ type: "completed" }] }]
  : [{ type: "completed" }];

/** Ten sessions, `s0` to `s9`, without any interaction. */
function start() {
  const events: WorkspaceEvent[] = [];
  const agent = new ScriptedAgent({ script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios.empty, agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  handle({ type: "project.create", projectId: "p", discussionId: "s0", name: "Notes", color: "#6d5bd0", agentOverride: null });
  for (let index = 1; index < 10; index += 1) handle({ type: "discussion.create", discussionId: `s${index}`, projectId: "p" });
  const recent = () => handle({ type: "workspace.get" }).recentSessions;
  return {
    core, agent, handle, recent,
    shown: () => events.flatMap((event) => event.type === "recent-sessions.changed" ? [event.discussionIds] : []),
    draft: (discussionId: string, text: string) => handle({ type: "draft.save", discussionId, text }),
    submit: (discussionId: string, text = "Hello", submissionId = `to-${discussionId}-${text}`) =>
      handle({ type: "message.submit", discussionId, submissionId, text, selection: sampleSelection }),
  };
}
const eight = ["s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7"];

test("a ninth session takes the row of the one that was left alone the longest", () => {
  const { core, recent, draft, shown } = start();
  for (const id of eight) draft(id, "An idea");
  draft("s0", "An idea, continued");
  expect(recent()).toEqual(eight);
  draft("s8", "N");
  const replaced = ["s0", "s8", "s2", "s3", "s4", "s5", "s6", "s7"];
  expect(recent()).toEqual(replaced);
  const changes = shown().length;
  draft("s8", "Next");
  draft("s3", "Back to an older one");
  expect(recent()).toEqual(replaced);
  expect(shown()).toHaveLength(changes);
  expect(shown().at(-1)).toEqual(replaced);
  core.close();
  const again = start();
  expect(again.recent()).toEqual(replaced);
  again.core.close();
});

test("only what the person wrote, sent or answered counts", () => {
  const { core, agent, handle, recent, draft, submit } = start();
  draft("s1", "");
  draft("s1", " \n");
  handle({ type: "discussion.rename", discussionId: "s1", title: "Renamed" });
  expect(submit("missing")).toMatchObject({ status: "rejected" });
  expect(recent()).toEqual([]);

  submit("s2", "Ask me");
  const runId = runIdFor("to-s2-Ask me");
  draft("s3", "Later");
  // The reply comes after the draft, and changes nothing.
  agent.deliver(runId);
  for (const id of ["s4", "s5", "s6", "s7", "s8", "s9"]) draft(id, "Later");
  const request = handle({ type: "workspace.get" }).requests[0]!;
  expect(handle({ type: "request.answer", runId, requestId: request.id, decision: "deny" })).toEqual({ status: "accepted" });
  expect(recent()).toEqual(["s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"]);
  // The answer made s2 the latest, so s3 goes first.
  draft("s1", "Now");
  expect(recent()).toEqual(["s2", "s1", "s4", "s5", "s6", "s7", "s8", "s9"]);
  // Saving the same words again is no edit.
  draft("s4", "Later");
  draft("s0", "Now");
  expect(recent()[2]).toBe("s0");
  core.close();
});

test("a prompt from a dialog and a message in a thread count for the discussion in the sidebar", () => {
  const { core, handle, recent, draft } = start();
  handle({ type: "prompt.move", place: { type: "discussion", projectId: "p" }, discussionId: "s5", text: "From the dialog" });
  handle({ type: "discussion.create", discussionId: "side", projectId: "p", title: "Sizes", focus: { mainId: "s6", question: "Which size?" } });
  draft("side", "Small");
  expect(recent()).toEqual(["s5", "s6"]);
  core.close();
});

test("a closed session leaves its row to the next one, and gets it back when it opens again", () => {
  const { core, handle, recent, draft, shown } = start();
  for (const id of ["s9", ...eight]) draft(id, "An idea");
  // s9 came first, so s7 took its row.
  expect(recent()).toEqual(["s7", "s0", "s1", "s2", "s3", "s4", "s5", "s6"]);
  handle({ type: "discussion.close", discussionId: "s2" });
  expect(recent()).toEqual(["s7", "s0", "s1", "s9", "s3", "s4", "s5", "s6"]);
  expect(shown().at(-1)).toEqual(recent());
  handle({ type: "discussion.reopen", discussionId: "s2" });
  expect(recent()).toEqual(["s7", "s0", "s1", "s2", "s3", "s4", "s5", "s6"]);
  for (const id of eight.slice(2)) handle({ type: "discussion.close", discussionId: id });
  expect(recent()).toEqual(["s9", "s0", "s1"].toSorted((a, b) => recent().indexOf(a) - recent().indexOf(b)));
  expect(recent()).toHaveLength(3);
  core.close();
});

test("rows close up when nobody takes the place of one that left", () => {
  expect(arrangeRecent(["a", "b", "c"], ["c", "a"])).toEqual(["a", "c"]);
  expect(arrangeRecent(["a", "b", "c"], ["y", "x", "c"])).toEqual(["y", "x", "c"]);
});

test("an existing workspace starts with the sessions that were written to last", () => {
  const path = join(folder, "old.db");
  const before = migrations.slice(0, migrations.indexOf(recentSessionsMigration));
  new Store(path, before).close();
  const old = new DatabaseSync(path);
  old.exec(`INSERT INTO projects (id, name, color, position) VALUES ('p', 'Notes', '#000000', 0)`);
  const add = (id: string, submission: string, role = "user", { closed = false, focus = null as string | null } = {}) => {
    old.prepare("INSERT INTO discussions (id, title, home_project_id, position, closed_at, focus) VALUES (?, ?, 'p', 0, ?, ?) ON CONFLICT (id) DO NOTHING").run(id, id, closed ? "2026-01-01" : null, focus);
    old.prepare("INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, origin, agent) VALUES (?, ?, ?, ?, 'completed', 'user', '{}')").run(submission, id, submission, submission);
    old.prepare("INSERT INTO entries (id, discussion_id, run_id, transport_role, text) VALUES (?, ?, ?, ?, 'Hello')").run(submission, id, submission, role);
  };
  for (const id of ["a", "b", "c"]) add(id, `first-${id}`);
  add("a", "second-a");
  add("b", "reply-b", "agent");
  add("launched", "launch-1");
  add("gone", "first-gone", "user", { closed: true });
  add("side", "first-side", "user", { focus: JSON.stringify({ mainId: "b", question: "?" }) });
  add("lost", "first-lost", "user", { focus: JSON.stringify({ mainId: "missing", question: "?" }) });
  old.close();
  const store = new Store(path);
  expect(store.recent.list()).toEqual(["b", "a", "c"]);
  store.close();
});

test.each([1, 2, 3, 4])("resumes an Octies database after fork step %i", (steps) => {
  const database = new DatabaseSync(":memory:");
  try {
    const fork = migrations.indexOf(recentSessionsMigration);
    const branch = [...migrations.slice(fork + 2, fork + 5), recentSessionsMigration];
    migrate(database, [...migrations.slice(0, fork), ...branch.slice(0, steps)]);
    database.exec("INSERT INTO octie_templates VALUES ('example', '{}')");
    migrate(database);
    expect(database.prepare("SELECT id FROM octie_templates").get()).toEqual({ id: "example" });
    for (const table of ["recent_sessions", "experiment_settings", "octie_usage"]) {
      expect(database.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table)).toBeDefined();
    }
  } finally {
    database.close();
  }
});

test.each([1, 2, 3])("resumes a database of a brief progress build after fork step %i", (steps) => {
  const database = new DatabaseSync(":memory:");
  try {
    const fork = migrations.indexOf(recentSessionsMigration) + 2;
    const branch = [briefUpdatesMigration, ...migrations.slice(fork, fork + 3)];
    migrate(database, [...migrations.slice(0, fork), ...branch.slice(0, steps)]);
    migrate(database);
    for (const table of ["octie_templates", "octie_schedule", "octie_usage"]) {
      expect(database.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table)).toBeDefined();
    }
    expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: migrations.length });
  } finally {
    database.close();
  }
});
