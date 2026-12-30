import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentSelection, CoreCommand, IdeaSource, WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { migrations } from "../src/migrations.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { Store } from "../src/store.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-ideas-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const { diagnostics, checkout, octave: projectId, oes } = fixtureIds;
const missing: AgentSelection = { backendId: "sample-missing", modelId: null, thinkingId: null };

function start() {
  const events: WorkspaceEvent[] = [];
  const agent = new ScriptedAgent({ script: scenarios["busy-workspace"].script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios["busy-workspace"], agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  const workspace = () => handle({ type: "workspace.get" });
  return {
    core,
    agent,
    events,
    handle,
    workspace,
    ideas: () => workspace().ideas,
    pending: () => workspace().ideas.suggestions.filter(({ status }) => status === "pending"),
    save: (ideaId: string, text: string, source: IdeaSource | null = null, project: string = projectId) => handle({ type: "idea.save", ideaId, projectId: project, text, source }),
    submit: (discussionId: string, submissionId: string, text: string, selection = sampleSelection) => handle({ type: "message.submit", discussionId, submissionId, text, selection }),
    finish: (submissionId: string) => {
      for (let step = 0; step < 4; step += 1) agent.deliver(runIdFor(submissionId));
    },
  };
}

test("a note keeps its text, its source and its place after a restart, and can come back after it was removed", () => {
  const first = start();
  first.submit(diagnostics, "one", "Hello");
  const source: IdeaSource = { discussionId: diagnostics, entryId: `${runIdFor("one")}-request`, quote: "Hello", start: 0 };
  expect(first.save("a", "v")).toEqual({ status: "accepted" });
  first.save("a", "voice\n\ncommands");
  first.save("b", "Second", source);
  first.save("b", "Second, longer", null);
  first.handle({ type: "idea.remove", ideaId: "a" });
  expect(first.ideas().notes.map(({ id }) => id)).toEqual(["b"]);
  first.handle({ type: "idea.restore", ideaId: "a" });
  first.handle({ type: "ideas.resize", width: 420 });
  first.core.close();

  const { notes, paneWidth } = start().ideas();
  expect(notes).toMatchObject([{ id: "a", text: "voice\n\ncommands", sources: [] }, { id: "b", text: "Second, longer", sources: [source] }]);
  expect(paneWidth).toBe(420);
});

test("a note belongs to one project, and so does everything it refers to", () => {
  const octave = start();
  octave.save("a", "Mine");
  expect(octave.save("a", "Theirs", null, oes)).toEqual({ status: "rejected", reason: "unknown-idea" });
  // The checkout discussion is shown in Octave too, but its words belong to OES.
  expect(octave.save("b", "x", { discussionId: checkout, entryId: null, quote: "", start: null })).toEqual({ status: "rejected", reason: "unknown-source" });
  expect(octave.save("b", "x", { discussionId: diagnostics, entryId: "nowhere", quote: "", start: null })).toEqual({ status: "rejected", reason: "unknown-source" });
  expect(octave.save("b", "x", null, "nowhere")).toEqual({ status: "rejected", reason: "unknown-project" });
  expect(octave.handle({ type: "idea.start", discussionId: "new", projectId: oes, ideaIds: ["a"] })).toEqual({ status: "rejected", reason: "unknown-idea" });
  expect(octave.workspace().discussions.some(({ id }) => id === "new")).toBe(false);
});

test("notes start one ordinary discussion, and each start is a new one", () => {
  const octave = start();
  octave.save("a", "Voice commands\n\nHands are busy.");
  octave.save("b", "Phone approvals");
  const begin = (discussionId: string) => octave.handle({ type: "idea.start", discussionId, projectId, ideaIds: ["b", "a"] });
  const text = "Phone approvals\n\n---\n\nVoice commands\n\nHands are busy.\n\n---\n\nHelp me explore these ideas together.";
  expect(begin("new")).toEqual({ status: "accepted", text });
  expect(begin("new")).toEqual({ status: "rejected", reason: "id-conflict" });
  expect(octave.workspace().drafts["new"]).toBe(text);

  const { connections } = octave.agent.stats;
  expect(octave.submit("new", "s", text)).toMatchObject({ status: "accepted", duplicate: false });
  expect(octave.submit("new", "s", text)).toMatchObject({ status: "accepted", duplicate: true });
  expect(octave.agent.stats.connections).toBe(connections + 1);
  octave.finish("s");

  // What was sent stays, whatever happens to the note or the discussion.
  octave.save("a", "Something else");
  octave.handle({ type: "discussion.close", discussionId: "new" });
  begin("again");
  const { drafts, discussions, ideas } = octave.workspace();
  expect(drafts["new"]).toBeUndefined();
  expect(discussions.find(({ id }) => id === "new")).toMatchObject({ title: "Phone approvals", closedAt: expect.any(String) });
  expect(octave.handle({ type: "history.get", discussionId: "new", before: null })).toMatchObject({ page: { entries: [{ role: "user", text }, { role: "agent" }] } });
  expect(ideas.notes.map((note) => note.text)).toEqual(["Something else", "Phone approvals"]);
  expect(ideas.links).toEqual([{ ideaId: "b", discussionId: "new" }, { ideaId: "a", discussionId: "new" }, { ideaId: "b", discussionId: "again" }, { ideaId: "a", discussionId: "again" }]);
});

test("a refused agent and a restart leave the draft, and nothing was sent", () => {
  const first = start();
  first.save("a", "Voice commands");
  first.handle({ type: "idea.start", discussionId: "new", projectId, ideaIds: ["a"] });
  const { connections } = first.agent.stats;
  expect(first.submit("new", "s", "Voice commands\n\nHelp me explore this idea.", missing)).toEqual({ status: "rejected", reason: "backend-unavailable" });
  expect(first.agent.stats.connections).toBe(connections);
  first.core.close();
  const { drafts, runs, ideas } = start().workspace();
  expect(drafts["new"]).toBe("Voice commands\n\nHelp me explore this idea.");
  expect(runs.filter(({ discussionId }) => discussionId === "new")).toEqual([]);
  expect(ideas.links).toEqual([{ ideaId: "a", discussionId: "new" }]);
});

test("empty, removed and oversized notes start nothing", () => {
  const octave = start();
  octave.save("empty", " ");
  octave.save("long", "x".repeat(100_000));
  octave.save("gone", "Gone");
  octave.handle({ type: "idea.remove", ideaId: "gone" });
  const reasons = ["empty", "long", "gone"].map((id) => octave.handle({ type: "idea.start", discussionId: "new", projectId, ideaIds: [id] }));
  expect(reasons).toMatchObject([{ reason: "empty-idea" }, { reason: "too-long" }, { reason: "unknown-idea" }]);
  expect(octave.workspace().drafts["new"]).toBeUndefined();
});

test("suggestions come from messages of their own project, once, with every place they were said", () => {
  const octave = start();
  expect(octave.pending()).toEqual([]);
  octave.submit(diagnostics, "one", "Decision: keep the name. At some point we could also support voice commands.");
  octave.finish("one");
  octave.submit(diagnostics, "two", "Maybe support voice commands later.");
  octave.finish("two");
  octave.submit(diagnostics, "three", "We could show the cost per project later.");
  const [voice, cost] = octave.pending();
  expect(voice).toMatchObject({ projectId, text: "Support voice commands.", sources: [{ entryId: `${runIdFor("one")}-request`, quote: "At some point we could also support voice commands." }, { entryId: `${runIdFor("two")}-request` }] });
  expect(cost).toMatchObject({ text: "Show the cost per project" });
  expect(octave.pending()).toHaveLength(2);

  octave.handle({ type: "suggestion.dismiss", suggestionId: voice!.id });
  octave.finish("three");
  octave.submit(diagnostics, "four", "Later we could support voice commands.");
  expect(octave.pending().map(({ id }) => id)).toEqual([cost!.id]);
  octave.handle({ type: "suggestion.restore", suggestionId: voice!.id });
  expect(octave.pending()).toHaveLength(2);

  // Saving is all or nothing.
  const items = [{ suggestionId: voice!.id, ideaId: "a" }, { suggestionId: cost!.id, ideaId: "b" }];
  expect(octave.handle({ type: "suggestion.save", projectId: oes, items })).toEqual({ status: "rejected", reason: "unknown-suggestion" });
  expect(octave.handle({ type: "suggestion.save", projectId, items: items.slice(0, 1) })).toEqual({ status: "accepted" });
  expect(octave.handle({ type: "suggestion.save", projectId, items })).toEqual({ status: "rejected", reason: "already-decided" });
  expect(octave.ideas()).toMatchObject({ notes: [{ id: "a", text: "Support voice commands.", sources: [{}, {}, {}] }], suggestions: [{ id: cost!.id, status: "pending" }] });
  octave.core.close();
  expect(start().pending().map(({ id }) => id)).toEqual([cost!.id]);
});

test("a thought that is already a note is not suggested again", () => {
  const octave = start();
  octave.save("a", "Voice commands");
  octave.submit(diagnostics, "one", "Voice commands, maybe later. We could add a dark theme later.");
  const [suggestion] = octave.pending();
  expect(octave.pending()).toHaveLength(1);
  octave.finish("one");
  // Saved by hand from the same passage.
  const quote = suggestion!.sources[0]!;
  octave.save("b", "My own words", { ...quote, start: 3 });
  expect(octave.pending()).toEqual([]);
  // The message that starts a discussion repeats the note.
  octave.save("c", "Maybe later: a printable ticket");
  octave.save("c", "Tickets");
  octave.save("d", "Maybe later: a printable ticket");
  octave.handle({ type: "idea.start", discussionId: "new", projectId, ideaIds: ["d"] });
  octave.save("d", "Other words");
  octave.submit("new", "s", octave.workspace().drafts["new"]!);
  expect(octave.pending()).toEqual([]);
});

test("a suggestion comes back when the note that settled it is removed", () => {
  const octave = start();
  octave.submit(diagnostics, "one", "We could support voice commands later.");
  const [suggestion] = octave.pending();
  const source = { ...suggestion!.sources[0]!, start: 0 };
  const remove = (ideaId: string) => octave.handle({ type: "idea.remove", ideaId });
  octave.save("a", "By mistake", source);
  expect(octave.pending()).toEqual([]);
  remove("a");
  expect(octave.pending()).toEqual([suggestion]);
  octave.handle({ type: "idea.restore", ideaId: "a" });
  expect(octave.pending()).toEqual([]);

  // From here on it belongs to the note that was chosen in the review.
  remove("a");
  octave.handle({ type: "suggestion.save", projectId, items: [{ suggestionId: suggestion!.id, ideaId: "b" }] });
  octave.handle({ type: "idea.restore", ideaId: "a" });
  remove("a");
  expect(octave.pending()).toEqual([]);
});

test("a profile from before Ideas keeps everything and gets suggestions from its old messages", () => {
  const path = join(folder, "octave.db");
  const before = migrations.slice(0, 7);
  const old = new DatabaseSync(path);
  for (const sql of before) old.exec(sql);
  old.exec(`PRAGMA user_version = 7;
    INSERT INTO projects (id, name, color, position) VALUES ('${projectId}', 'Octave', '#6d5bd0', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'Old', '${projectId}', 0);
    INSERT INTO drafts VALUES ('d', 'half a thought');
    INSERT INTO briefs VALUES ('d', '{"goal":"Mine","openQuestions":"","acceptanceChecks":"","excludedDecisionIds":[]}');
    INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, origin, agent) VALUES ('r', 'd', 's', 'c', 'completed', 'user', '{"backendId":"sample","modelId":null,"thinkingId":null}');
    INSERT INTO entries VALUES (1, 'e', 'd', 'r', 'user', 'We could add a dark theme later.'), (2, 'f', 'd', 'r', 'agent', 'Noted.')`);
  old.close();

  // A migration that fails leaves the old version in place.
  expect(() => new Store(path, [...before, "CREATE TABLE half (id TEXT); INSERT INTO nowhere VALUES (1)"])).toThrow();
  const first = start();
  expect(first.workspace()).toMatchObject({ drafts: { d: "half a thought" }, briefs: { d: { goal: "Mine" } } });
  expect(first.pending()).toMatchObject([{ text: "Add a dark theme", sources: [{ discussionId: "d", entryId: "e" }] }]);
  first.core.close();
  const again = start();
  expect(again.pending()).toHaveLength(1);
  again.core.close();
  expect(() => new Store(path, before)).toThrow("database-newer-than-app");
});

test("a captured idea empties the draft of its project only, once, and never newer words", () => {
  const { core, handle, ideas } = start();
  const draft = (project: string) => ({ type: "idea", projectId: project }) as const;
  const write = (project: string, text: string) => handle({ type: "prompt.save", place: draft(project), text });
  const read = (project: string) => handle({ type: "prompt.get", place: draft(project) });
  const capture = (ideaId: string, text: string, project: string = projectId) => handle({ type: "idea.capture", ideaId, projectId: project, text });
  write(projectId, "First");
  write(oes, "First");
  expect(capture("a", " \n")).toEqual({ status: "rejected", reason: "empty-idea" });
  expect(capture("a", "First", "unknown")).toEqual({ status: "rejected", reason: "unknown-project" });
  expect(ideas().notes).toEqual([]);
  expect(read(projectId)).toMatchObject({ text: "First" });

  expect(capture("a", "First")).toEqual({ status: "accepted" });
  // Its answer got lost, so it is sent again.
  expect(capture("a", "First")).toEqual({ status: "accepted" });
  expect(ideas().notes).toMatchObject([{ id: "a", projectId, text: "First", sources: [] }]);
  expect(read(projectId)).toMatchObject({ text: "" });
  expect(read(oes)).toMatchObject({ text: "First" });
  expect(capture("a", "First", oes)).toEqual({ status: "rejected", reason: "unknown-idea" });

  write(projectId, "Second, and newer");
  capture("b", "Second");
  expect(read(projectId)).toMatchObject({ text: "Second, and newer" });
  core.close();
});
