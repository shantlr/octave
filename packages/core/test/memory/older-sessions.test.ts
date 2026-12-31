import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { migrations } from "../../src/migrations.ts";
import { folder, start } from "./support.ts";

const agent = JSON.stringify({ backendId: "claude-code", modelId: null, thinkingId: null });

/** A profile from before there was a memory: one session of Claude Code that got two decisions with its first message. */
function olderProfile() {
  const before = migrations.slice(0, migrations.findIndex((step) => step.includes("memory_clock")));
  const old = new DatabaseSync(join(folder, "octave.db"));
  old.exec("PRAGMA foreign_keys = OFF");
  for (const step of before) old.exec(step);
  old.exec(`
    PRAGMA user_version = ${before.length};
    INSERT INTO projects (id, name, color, position) VALUES ('octave', 'Octave', '#000', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('sidebar', 'Old', 'octave', 0);
    INSERT INTO decisions (id, discussion_id, source_entry_id, text, rationale, status)
      VALUES ('order', 'sidebar', NULL, 'Stable order', '', 'active'), ('icons', 'sidebar', NULL, 'Red icons', '', 'withdrawn'), ('tabs', 'sidebar', NULL, 'No tabs', '', 'active');
    INSERT INTO agent_sessions (id, discussion_id, backend_id, provider_session_id) VALUES ('session', 'sidebar', 'claude-code', 'provider-old');
    INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, origin, session_id, agent) VALUES ('run-old', 'sidebar', 'old', 'connection', 'completed', 'user', 'session', '${agent}');
    INSERT INTO entries (id, discussion_id, run_id, role, text) VALUES ('run-old-request', 'sidebar', 'run-old', 'user', 'Plan the list'), ('run-old-reply', 'sidebar', 'run-old', 'agent', 'I will sort rows as you decided');
  `);
  old.close();
}

type App = ReturnType<typeof start>;
const decision = (app: App, id: string) => app.items().find(({ decisionId }) => decisionId === id)!;
/** What the next message would do, and then the message itself. */
function send(app: App, text: string, backendId = "claude-code") {
  const loaded = app.handle({ type: "memory.preview", discussionId: "sidebar", text, agent: { backendId, modelId: null, thinkingId: null } });
  const connection = app.submit(text, { agent: backendId, id: text });
  connection.tell({ type: "session", providerSessionId: connection.run.session.providerSessionId ?? `provider-${text}`, effective: null });
  connection.say("Fine");
  connection.complete();
  return { ...connection.run, renewal: loaded.status === "loaded" && loaded.preview.session };
}

test("an older session goes on after the update, also with a decision that was withdrawn long ago", () => {
  olderProfile();
  const app = start();
  const run = send(app, "Next");
  expect(run).toMatchObject({ renewal: "continued", session: { providerSessionId: "provider-old" } });
  expect(run.prompt).toContain("Stable order");
  expect(run.prompt).not.toContain("Red icons");
  app.core.close();
});

test.each(["exclude", "withdraw"] as const)("%s of a decision that an older session got starts it fresh, once, without its old replies", (action) => {
  olderProfile();
  const app = start();
  expect(app.edit(decision(app, "order"), { action })).toBe("saved");
  const run = send(app, "Next");
  expect(run).toMatchObject({ renewal: "renewed", session: { providerSessionId: null } });
  expect(run.prompt).toContain("No tabs");
  expect(run.prompt).toContain("Plan the list");
  expect(run.prompt).not.toMatch(/Stable order|as you decided/);
  expect(send(app, "And then")).toMatchObject({ renewal: "continued", session: { providerSessionId: "provider-Next" } });
  app.core.close();
  // The new session stays, also after a restart.
  const again = start();
  expect(send(again, "Later")).toMatchObject({ renewal: "continued", session: { providerSessionId: "provider-Next" } });
  again.core.close();
});

test("a decision from after the update says nothing about an older session", () => {
  olderProfile();
  const app = start();
  app.handle({ type: "decision.save", decision: { id: "new", discussionId: "sidebar", sourceEntryId: null, text: "Big headings", rationale: "", status: "active" } });
  app.edit(decision(app, "new"), { action: "exclude" });
  expect(send(app, "Next")).toMatchObject({ renewal: "continued", session: { providerSessionId: "provider-old" } });
  app.core.close();
});

test("another agent does not hear about it through the old replies either", () => {
  olderProfile();
  const app = start();
  app.edit(decision(app, "order"), { action: "exclude" });
  const { prompt } = send(app, "Next", "codex");
  expect(prompt).not.toMatch(/Stable order|as you decided/);
  expect(prompt).toContain("Plan the list");
  app.core.close();
});

test("what a session was started without is still known after a restart", () => {
  const app = start();
  const run = send(app, "Paint it purple");
  app.handle({ type: "decision.save", decision: { id: "purple", discussionId: "sidebar", sourceEntryId: `${run.runId}-request`, text: "Purple", rationale: "", status: "active" } });
  app.edit(decision(app, "purple"), { action: "exclude" });
  expect(send(app, "Next").renewal).toBe("renewed");
  app.core.close();
  const again = start();
  expect(send(again, "Later")).toMatchObject({ renewal: "continued", session: { providerSessionId: "provider-Next" } });
  again.core.close();
});

test("messages from before the update are not read for the memory", () => {
  olderProfile();
  const app = start({ memory: { defaults: { backgroundTokens: 100_000 }, reconcile: { messages: 1, idleTime: 1 } } });
  expect(app.core.memoryStatus("sidebar").gaps).toEqual([]);
  app.core.close();
});

test("what was known before problems could be solved is there afterwards, word for word and with its past", () => {
  const list = migrations.slice(0, migrations.findIndex((step) => step.includes("'resolved', 'withdrawn'")));
  const database = new DatabaseSync(join(folder, "octave.db"));
  database.exec("PRAGMA foreign_keys = OFF");
  for (const step of list) database.exec(step);
  database.exec(`
    PRAGMA user_version = ${list.length};
    INSERT INTO projects (id, name, color, position) VALUES ('octave', 'Octave', '#000', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('sidebar', 'Old', 'octave', 0);
    INSERT INTO memory_items (id, scope, topic, kind) VALUES ('old', 'project', 'Export', 'decision'), ('new', 'project', 'Export', 'decision'), ('slow', 'project', 'Export', 'problem');
    INSERT INTO memory_item_projects (item_id, project_id) VALUES ('old', 'octave'), ('new', 'octave'), ('slow', 'octave');
    INSERT INTO memory_sources (id, item_id, discussion_id, excerpt, position) VALUES ('s1', 'old', 'sidebar', 'CSV', 1), ('s2', 'new', 'sidebar', 'JSON', 2), ('s3', 'slow', 'sidebar', 'Slow', 3);
    INSERT INTO memory_revisions (item_id, revision, state, text, source_id, cause, replaced_by, position)
      VALUES ('old', 1, 'active', 'Export CSV', 's1', 'captured', NULL, 1), ('new', 1, 'active', 'Export JSON', 's2', 'captured', NULL, 2), ('old', 2, 'superseded', 'Export CSV', 's1', 'superseded', 'new', 3), ('slow', 1, 'active', 'Exports are slow', 's3', 'captured', NULL, 4);
    UPDATE memory_clock SET position = 4;
  `);
  const read = (from: DatabaseSync) => from.prepare("SELECT * FROM memory_revisions ORDER BY rowid").all();
  const before = read(database);
  database.close();

  const app = start();
  expect(app.states("sidebar", "export")).toEqual(["active: Export JSON", "active: Exports are slow", "superseded: Export CSV"]);
  app.core.close();
  const after = new DatabaseSync(join(folder, "octave.db"));
  expect(read(after)).toMatchObject(before);
  expect(() => after.exec("DELETE FROM memory_revisions")).toThrow("never deleted");
  after.close();
});
