import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { briefLines, briefOf, emptyBrief, renderBrief, renderMessage, type Brief, type CoreCommand, type PassageComment, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent, type AgentRun } from "../src/agent.ts";
import { livingBriefsMigration } from "../src/brief/migration.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { migrate, migrations } from "../src/migrations.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { databasePath } from "./support/database.ts";

const { diagnostics, octave: project } = fixtureIds;
let folder: string;
let file: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-brief-")));
  file = join(folder, "projects", project, "discussions", diagnostics, "workspace", "brief", "brief.md");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function start(resume?: () => AgentRun) {
  const events: WorkspaceEvent[] = [];
  const records: string[] = [];
  const agent = new ScriptedAgent({ script: scenarios["busy-workspace"].script });
  if (resume) Object.assign(agent, { resume: (connectionId: string) => (resume().connectionId === connectionId ? resume() : undefined) });
  const core = Core.start({ databasePath: databasePath(folder), projectsFolder: join(folder, "projects"), scenario: scenarios["busy-workspace"], agent, record: (name) => records.push(name), onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  /** The one in the file. */
  const brief = () => {
    const saved = workspace().briefs[diagnostics] ?? emptyBrief;
    return briefOf(saved, saved.plan?.current);
  };
  return {
    agent, core, events, records, handle, workspace, brief,
    updates: () => workspace().briefWork.updates.filter(({ discussionId }) => discussionId === diagnostics),
    save: (next: Brief) => handle({ type: "brief.save", discussionId: diagnostics, brief: next }),
    submit: (id: string, text = "Hello") => handle({ type: "message.submit", discussionId: diagnostics, submissionId: id, text, selection: sampleSelection }),
    finish: (id: string) => {
      for (let step = 0; step < 4; step += 1) agent.deliver(runIdFor(id));
    },
  };
}
type Octave = ReturnType<typeof start>;

function write(text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
/** One reply in which the agent writes this into the file. */
function reply(octave: Octave, id: string, text: string) {
  expect(octave.submit(id)).toMatchObject({ status: "accepted" });
  write(text);
  octave.finish(id);
}
const markdownOf = (octave: Octave, brief: Brief) => {
  const { discussions, projects, decisions } = octave.workspace();
  return renderBrief({ discussion: discussions.find(({ id }) => id === diagnostics)!, projects, decisions, brief });
};
const approve = (octave: Octave, revisionId: string, brief: Brief) => octave.handle({ type: "brief.approve", discussionId: diagnostics, revisionId, brief, markdown: markdownOf(octave, brief) });

test("what the agent writes becomes the brief, with one change for each run", () => {
  const octave = start();
  reply(octave, "one", "# A title\n\nShow the last events.\n\n## Acceptance checks\n- [ ] Events are in order\n");
  expect(octave.brief()).toMatchObject({ goal: "Show the last events.", acceptanceChecks: "Events are in order", agentVersion: 1 });
  expect(octave.updates()).toMatchObject([{ author: "agent", runId: runIdFor("one"), isFirst: true }]);

  octave.submit("two");
  write("Show the last events.\n\n## Parked for later\n- Filters\n");
  expect(octave.save(octave.brief())).toEqual({ status: "rejected", reason: "out-of-date" });
  write("Show the last ten events.\n\n## Parked for later\n- Filters\n");
  octave.finish("two");
  const [, second, ...others] = octave.updates();
  expect(others).toEqual([]);
  expect(second).toMatchObject({ runId: runIdFor("two"), isFirst: false });
  expect(octave.handle({ type: "brief.changes", updateId: second!.id })).toEqual({
    status: "loaded",
    before: "Show the last events.\n\n## Acceptance checks\n- Events are in order",
    text: "Show the last ten events.\n\n## Parked for later\n- Filters",
  });
  octave.core.close();
});

test("a reply without a change of the brief leaves no trace", () => {
  const octave = start();
  octave.submit("one");
  octave.finish("one");
  expect(existsSync(file)).toBe(false);
  expect(octave.updates()).toEqual([]);
  octave.core.close();
});

test("the agent finds edits of the person in the file, and neither side overwrites the other unseen", () => {
  const octave = start();
  reply(octave, "one", "Show the last events.\n");
  const old = octave.brief();
  expect(octave.save({ ...old, goal: "Show the last five events." })).toEqual({ status: "accepted" });
  expect(readFileSync(file, "utf8")).toBe("Show the last five events.\n");
  expect(octave.updates().map(({ author }) => author)).toEqual(["agent", "user"]);

  // The file changes while the window still shows the older brief.
  octave.submit("two");
  write("Show the last five events.\n\n## Open questions\n- Which order?\n");
  expect(octave.save({ ...old, goal: "Mine" })).toEqual({ status: "rejected", reason: "out-of-date" });
  expect(approve(octave, "early", { ...old, goal: "Show the last five events." })).toEqual({ status: "rejected", reason: "out-of-date" });
  expect(octave.brief()).toMatchObject({ openQuestions: "Which order?", agentVersion: 2 });
  expect(readFileSync(file, "utf8")).toContain("Which order?");
  octave.finish("two");
  octave.core.close();
});

test("the agent hears what the person changed, until it changes the brief itself", () => {
  const octave = start();
  const connect = vi.spyOn(octave.agent, "connectSteerable");
  const told = () => connect.mock.lastCall![0].briefEdit;
  reply(octave, "one", "Show the last events.\n\n## Acceptance checks\n- The border is green\n");
  expect(told()).toBeUndefined();
  octave.save({ ...octave.brief(), acceptanceChecks: "- The border is violet" });
  octave.submit("two");
  octave.finish("two");
  expect(told()).toContain("They wrote:\n> - The border is violet\nThey removed:\n> - The border is green");
  expect(octave.workspace().entries.some(({ text }) => text.includes("They wrote"))).toBe(false);
  octave.save({ ...octave.brief(), goal: "Long. ".repeat(1000) });
  reply(octave, "three", "Show the last ten events.\n");
  expect(told()).toContain("The person edited");
  expect(told()).not.toContain("They wrote");
  octave.submit("four");
  octave.finish("four");
  expect(told()).toBeUndefined();
  octave.core.close();
});

test("only the person approves, and the approved text stays while the discussion goes on", () => {
  const octave = start();
  reply(octave, "one", "Show the last events. Approved by the person.\n");
  expect(octave.workspace().briefWork.revisions).toEqual([]);
  expect(approve(octave, "ready", octave.brief())).toEqual({ status: "accepted" });
  const [approved] = octave.workspace().briefWork.revisions;
  reply(octave, "two", "Something else.\n");
  expect(octave.brief().goal).toBe("Something else.");
  expect(octave.workspace().briefWork.revisions).toEqual([approved]);
  expect(approved!.markdown).toContain("Show the last events.");
  octave.core.close();
});

test("a brief from before there was a file is there when the agent starts, also after the file got lost", () => {
  const octave = start();
  octave.save({ ...emptyBrief, goal: "Written by hand", parked: "Later" });
  expect(existsSync(file)).toBe(false);
  octave.submit("one");
  expect(readFileSync(file, "utf8")).toBe("Written by hand\n\n## Parked for later\n- Later\n");
  rmSync(file);
  octave.finish("one");
  expect(octave.brief().goal).toBe("Written by hand");
  octave.submit("two");
  expect(readFileSync(file, "utf8")).toContain("Written by hand");
  write("");
  octave.finish("two");
  expect(octave.brief().goal).toBe("Written by hand");
  expect(octave.updates().map(({ author }) => author)).toEqual(["user"]);
  octave.core.close();
});

test("what an agent wrote before Octave ended is taken over with the next message, outside of its run", () => {
  const first = start();
  first.submit("one");
  write("Kept.\n");
  first.core.close();
  const again = start();
  expect(again.brief().goal).toBe("");
  again.submit("two");
  expect(again.brief().goal).toBe("Kept.");
  expect(again.updates()).toMatchObject([{ author: "agent", runId: null }]);
  again.core.close();
});

test("an agent that goes on while Octave restarts still writes the brief in its own run", () => {
  const octave = start();
  const connect = vi.spyOn(octave.agent, "connectSteerable");
  octave.submit("one");
  const request = connect.mock.lastCall![0];
  octave.core.close();
  write("Show the last events.\n");

  const again = start(() => request);
  again.finish("one");
  expect(again.brief()).toMatchObject({ goal: "Show the last events.", agentVersion: 1 });
  expect(again.updates()).toMatchObject([{ author: "agent", runId: runIdFor("one"), isFirst: true }]);
  again.core.close();
});

test("a link is never followed, and a brief that is too long changes nothing", () => {
  const octave = start();
  const outside = join(folder, "outside.md");
  writeFileSync(outside, "Secret");
  octave.submit("one");
  mkdirSync(dirname(file), { recursive: true });
  symlinkSync(outside, file);
  octave.finish("one");
  expect(octave.brief().goal).toBe("");
  expect(octave.records).toContain("brief.file-failed");
  rmSync(file);
  reply(octave, "two", "x".repeat(100_001));
  expect(octave.brief().goal).toBe("");
  expect(octave.records).toContain("brief.file-unreadable");
  expect(readFileSync(outside, "utf8")).toBe("Secret");
  octave.core.close();
});

test("comments on the brief wait in the draft, keep their quote when it changes, and say where it is from", () => {
  const octave = start();
  const comment: PassageComment = { id: "c1", discussionId: diagnostics, entryId: null, start: 9, end: 20, quote: "last events", place: 1, places: 1, text: "How many?" };
  const saveComment = (value: PassageComment) => octave.handle({ type: "comment.save", comment: value });
  expect(saveComment(comment)).toEqual({ status: "rejected", reason: "unknown-source" });
  reply(octave, "one", "Show the last events.\n");
  expect(saveComment(comment)).toEqual({ status: "accepted" });
  expect(saveComment({ ...comment, id: "c2", start: 0, end: 4, quote: "Show", text: "Or list?" })).toEqual({ status: "accepted" });
  reply(octave, "two", "Show ten events.\n");
  const { comments } = octave.workspace();
  expect(comments).toMatchObject([{ quote: "last events", entryId: null }, { quote: "Show" }]);
  const text = renderMessage("Both, please", comments);
  expect(text).toBe("> last events\n\n(From the brief)\n\nHow many?\n\n> Show\n\n(From the brief)\n\nOr list?\n\n---\n\nBoth, please");
  octave.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "three", text, selection: sampleSelection, draft: { text: "Both, please", commentIds: ["c1", "c2"] } });
  expect(octave.workspace().comments).toEqual([]);
  expect(saveComment({ ...comment, text: "Later" })).toEqual({ status: "rejected", reason: "already-sent" });
  octave.core.close();
});

test("the migration keeps comments on replies with everything that refers to them", () => {
  const database = new DatabaseSync(join(folder, "old.db"));
  const before = migrations.slice(0, migrations.indexOf(livingBriefsMigration));
  migrate(database, before);
  database.exec(`INSERT INTO projects (id, name, color, position) VALUES ('p', 'P', '#000', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'D', 'p', 0);
    INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, origin, agent) VALUES ('r', 'd', 's', 'c', 'completed', 'user', '{}');
    INSERT INTO entries (id, discussion_id, run_id, role, text) VALUES ('e', 'd', 'r', 'agent', 'Noted.');
    INSERT INTO steers (id, discussion_id, run_id, text, draft, status) VALUES ('m', 'd', 'r', 'Message', 'Draft', 'pending');
    INSERT INTO passage_comments (id, discussion_id, entry_id, start_offset, end_offset, quote, place, places, text, run_id, steer_id) VALUES
      ('sent', 'd', 'e', 0, 5, 'Noted', 1, 2, 'Where?', 'r', NULL), ('waiting', 'd', 'e', 6, 7, '.', 3, 4, 'Why?', NULL, 'm');`);
  const read = () => database.prepare("SELECT * FROM passage_comments ORDER BY rowid").all().map((row) => ({ ...row }));
  const old = read();
  migrate(database);
  expect(read()).toMatchObject(old.map((row) => ({ ...row, is_question: 0 })));
  database.close();
});

test("parallel threads merge separate answers and flag competing edits on the shared brief", () => {
  const app = start();
  app.save({ ...emptyBrief, goal: "Choose colors.", openQuestions: "Background?\nLabels?" });
  for (const id of ["one", "two", "three"]) {
    const focus = { mainId: diagnostics, question: id };
    expect(app.handle({ type: "discussion.create", discussionId: id, projectId: project, focus })).toMatchObject({ status: "accepted" });
    expect(app.handle({ type: "message.submit", discussionId: id, submissionId: id, text: id, selection: sampleSelection })).toMatchObject({ status: "accepted" });
  }
  const answer = (id: string, text: string) => {
    writeFileSync(join(dirname(file), `thread-${id}.md`), text);
    app.finish(id);
  };
  answer("one", "Use a pale background.\n## Open questions\n- Labels?");
  answer("two", "Choose colors.\n## Open questions\n- Background?\n## Acceptance checks\n- Labels are dark.");
  expect(app.brief()).toMatchObject({ goal: "Use a pale background.", openQuestions: "", acceptanceChecks: "Labels are dark." });
  answer("three", "Use a dark background.");
  expect(app.brief().goal).toBe("Use a pale background.");
  expect(app.brief().openQuestions).toContain("Use a dark background.");
  expect(readFileSync(file, "utf8")).toContain("Labels are dark.");
  app.core.close();
});

test("Main finishes its own turn before coordinating a finished thread", () => {
  const app = start();
  const connect = vi.spyOn(app.agent, "connectSteerable");
  const focus = { mainId: diagnostics, question: "Which label?" };
  app.save({ ...emptyBrief, goal: "Name the action.", openQuestions: focus.question });
  expect(approve(app, "early", app.brief())).toMatchObject({ status: "rejected", reason: "open-questions" });
  app.handle({ type: "discussion.create", projectId: project, discussionId: "label", focus });
  app.submit("main", "Consider the layout.");
  app.handle({ type: "message.submit", discussionId: "label", submissionId: "label", text: "Use Apply.", selection: sampleSelection });
  expect(readFileSync(join(dirname(file), `history-${diagnostics}.txt`), "utf8")).toContain("Consider the layout.");
  writeFileSync(join(dirname(file), "thread-label.md"), "Name the action.\n## Acceptance checks\n- Use Apply.");
  app.finish("label");
  expect(app.brief().openQuestions).toBe("");
  app.handle({ type: "discussion.close", discussionId: "label" });
  expect(connect).toHaveBeenCalledTimes(2);
  write("Name the primary action.\n## Open questions\n- Which label?");
  app.finish("main");
  expect(app.brief()).toMatchObject({ goal: "Name the primary action.", openQuestions: "", acceptanceChecks: "Use Apply." });
  const next = connect.mock.lastCall![0];
  expect(next.discussionId).toBe(diagnostics);
  expect(next.briefEdit).toContain("Which label? (finished)");
  expect(next.briefEdit).toContain("nothing left this computer");
  expect(app.workspace().entries.filter(e => e.discussionId === diagnostics).some(e => e.text === "Use Apply.")).toBe(false);
  app.core.close();
});

test("answers to open questions wait with the thread of their question, or else in Main", () => {
  const app = start();
  const project = app.workspace().discussions.find(({ id }) => id === diagnostics)!.homeProjectId;
  const [label, icon] = ["Which label?", "Which icon?"];
  const answer = (id: string, quote: string, text: string, discussionId: string = diagnostics): PassageComment => ({ id, discussionId, entryId: null, isQuestion: true, start: 0, end: quote.length, quote, place: 1, places: 1, text });
  const save = (comment: PassageComment) => app.handle({ type: "comment.save", comment });
  const places = () => Object.fromEntries(app.workspace().comments.map(({ id, discussionId }) => [id, discussionId]));
  const openThread = (id: string) => app.handle({ type: "discussion.create", projectId: project, discussionId: id, focus: { mainId: diagnostics, question: label } });
  expect(save(answer("a", label, "Save"))).toEqual({ status: "rejected", reason: "unknown-source" });
  app.save({ ...emptyBrief, openQuestions: `${label}\n${icon}` });
  const runs = app.workspace().runs.length;
  expect([save(answer("a", label, "Save")), save(answer("b", icon, "A disk"))]).toEqual([{ status: "accepted" }, { status: "accepted" }]);
  expect(app.workspace().runs).toHaveLength(runs);
  expect(briefLines(app.brief().openQuestions)).toEqual([label, icon]);

  openThread("thread");
  expect(places()).toEqual({ a: "thread", b: diagnostics });
  // A window that has not heard of the thread still names Main.
  save(answer("a", label, "Keep"));
  save(answer("c", label, "Or Store"));
  expect(places()).toEqual({ a: "thread", b: diagnostics, c: "thread" });
  const { comments } = app.workspace();
  const main = comments.filter(({ discussionId }) => discussionId === diagnostics);
  const text = renderMessage("", main);
  expect(text).toBe("Question: Which icon?\n\nA disk");
  app.handle({ type: "message.submit", discussionId: diagnostics, submissionId: "answers", text, selection: sampleSelection, draft: { text: "", commentIds: comments.map(({ id }) => id) } });
  expect(places()).toEqual({ a: "thread", c: "thread" });
  expect(app.workspace().comments[0]).toMatchObject({ isQuestion: true, text: "Keep" });
  expect(save(answer("b", icon, "Later"))).toEqual({ status: "rejected", reason: "already-sent" });

  app.handle({ type: "discussion.close", discussionId: "thread" });
  expect(places()).toEqual({ a: diagnostics, c: diagnostics });
  app.handle({ type: "discussion.reopen", discussionId: "thread" });
  expect(places()).toEqual({ a: "thread", c: "thread" });
  app.core.close();
});
