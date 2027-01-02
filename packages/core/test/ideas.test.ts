import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { attachment, ideaTitle, matchesSearch, splitAttachments, withAttachments, type AgentSelection, type Attachment, type CoreCommand, type IdeaSource, type WorkspaceChange, type WorkspaceEvent } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Ideas } from "../src/ideas/ideas.ts";
import { ideaTool } from "../src/ideas/tool.ts";
import { Ledger } from "../src/memory/capture/ledger.ts";
import { capped, offlineOctieCheck } from "../src/octie-runs.ts";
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
  first.handle({ type: "idea.remove", ideaId: "a", canUndo: true });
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
  // Its answer got lost. The same discussion is there once, with the same draft.
  expect(begin("new")).toEqual({ status: "accepted", text });
  expect(octave.handle({ type: "idea.start", discussionId: diagnostics, projectId, ideaIds: ["b", "a"] })).toEqual({ status: "rejected", reason: "id-conflict" });
  expect(octave.workspace().discussions.filter(({ id }) => id === "new")).toHaveLength(1);
  expect(octave.workspace().drafts["new"]).toBe(text);

  const { connections } = octave.agent.stats;
  expect(octave.submit("new", "s", text)).toMatchObject({ status: "accepted", duplicate: false });
  expect(octave.submit("new", "s", text)).toMatchObject({ status: "accepted", duplicate: true });
  expect(octave.agent.stats.connections).toBe(connections + 1);
  expect(begin("new")).toEqual({ status: "rejected", reason: "id-conflict" });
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
  octave.handle({ type: "idea.remove", ideaId: "gone", canUndo: true });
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
  const remove = (ideaId: string) => octave.handle({ type: "idea.remove", ideaId, canUndo: true });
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

test("evidence never falls through to a later agent echo or another discussion", () => {
  const app = start();
  const quote = "Review the garden";
  app.submit(diagnostics,"original",quote+" then "+quote);
  app.finish("original");
  app.core.close();
  const store = new Store(databasePath(folder));
  try {
    const entryId = runIdFor("original")+"-request";
    const original = store.findEntry(entryId)!;
    store.addEntry({...original,id:"echo",role:"agent",text:quote});
    expect(store.ideas.evidence(projectId,diagnostics,quote)).toBeUndefined();
    expect(store.ideas.evidence(projectId,diagnostics,quote,entryId)?.role).toBe("user");
    expect(store.ideas.evidence(projectId,checkout,quote,entryId)).toBeUndefined();
    const ideas = new Ideas({store,accept(work){store.transaction(work);return {status:"accepted"};},addDiscussion(){throw new Error();},isReadable:()=>true,release(){}});
    const reflect = ideaTool(store,ideas,[projectId],null,()=>true);
    const proposal = {project:projectId,discussionId:diagnostics,entryId,quote,raisedBy:"You",goal:"Review the garden",benefit:"Check the plans"};
    expect(reflect.call(proposal).isError).toBe(true);
    expect(reflect.call({...proposal,entryId:"echo",start:0}).isError).toBe(true);
    expect(reflect.call({...proposal,start:original.text.lastIndexOf(quote)}).isError).toBe(false);
  } finally {store.close();}
});

test("live and past discussions share outcomes, preserve authors and enrich saved notes only once", () => {
  const app = start();
  const quote = "I want tasks to run on my VPS";
  app.submit(diagnostics, "prior", quote + " so I can close my laptop and go to sleep.");
  app.finish("prior");
  app.core.close();
  const store = new Store(databasePath(folder));
  try {
    const ideas = new Ideas({ store, accept(work) { store.transaction(work); return { status: "accepted" }; },
      addDiscussion() { throw new Error(); }, isReadable: () => true, release() {} });
    const live = ideaTool(store, ideas, [projectId], diagnostics, () => true);
    const reflect = ideaTool(store, ideas, [projectId], null, () => true);
    const proposal = { project: projectId, quote, raisedBy: "You", goal: "Run jobs on a VPS", benefit: "Keep jobs going offline." };
    expect(live.call({...proposal, discussionId:"wrong"}).isError).toBe(true);
    expect(reflect.call({...proposal, entryId:"missing"}).isError).toBe(true);
    expect(reflect.call({...proposal, start:1}).isError).toBe(true);
    expect(live.call(proposal).isError).toBe(false);
    const [item] = store.ideas.snapshot().suggestions;
    const repeat = { ...proposal, goal: "Use a remote worker", match: item!.id };
    expect(reflect.call(repeat).isError).toBe(false);
    expect(reflect.call(repeat).isError).toBe(false);
    expect(reflect.call({ ...proposal, project: oes }).isError).toBe(true);
    expect(reflect.call({ ...proposal, quote: "invented" }).isError).toBe(true);
    const check = { ...proposal, goal: "Check remote capacity", raisedBy: "Octave", benefit: "Warn before jobs stall." };
    expect(reflect.call(check).isError).toBe(false);
    expect(store.ideas.snapshot().suggestions).toMatchObject([
      { sources: [{ via: "Live", raisedBy: "You" }] },
      { sources: [{ via: "Reflection", raisedBy: "Octave" }] },
    ]);
    ideas.handle({ type: "suggestion.save", projectId, items: [{ suggestionId: item!.id, ideaId: "saved" }] });
    for (let i = 0; i < 2; i++) reflect.call({ ...repeat, match: "saved", quote: "tasks to run on my VPS", raisedBy: "Octave" });
    expect(store.ideas.find("saved")!.sources).toHaveLength(2);
    expect(store.ideas.snapshot().suggestions).toHaveLength(1);
  } finally { store.close(); }
});

test("local workers meter cumulative usage with the desktop closed and replay safely", () => {
  const app = start();
  app.submit(diagnostics,"offline","Review notes");
  app.finish("offline");
  app.core.close();
  const path = databasePath(folder);
  const store = new Store(path);
  const request = {discussionId:diagnostics,submissionId:"offline",runId:runIdFor("offline")};
  try {
    store.saveOctieRun(diagnostics,{scope:"offline",templateId:"offline",projects:[projectId],global:false,
      combined:false,due:1,started:1,catchUp:false,role:"Review",tokens:0,cap:11000,skipped:0,status:"running",submission:"offline"});
  } finally {store.close();}
  const report = (totalTokens:number) => offlineOctieCheck(path,request,{totalTokens,inputTokens:null,outputTokens:null,models:null,costUsd:null,cachedTokens:null,leftOut:null});
  expect(report(8000)).toBe(true);
  expect(report(11000)).toBe(false);
  expect(report(8000)).toBe(false);
  const reopened = new Store(path);
  try {
    reopened.chargeOctie(diagnostics,request.runId,11000);
    expect(reopened.octieBalance().used).toBe(11000);
    expect(reopened.octieRun(diagnostics)?.tokens).toBe(11000);
  } finally {reopened.close();}
});

test("reflection counts cumulative research reports once and independently of memory jobs", () => {
  const app = start();
  app.submit(diagnostics, "research", "Read the notes.");
  app.finish("research");
  app.core.close();
  const store = new Store(databasePath(folder));
  try {
    store.saveOctieRun(diagnostics, { scope: "review", templateId: "review", projects: [projectId], global: false,
      combined: false, due: 1, started: 1, catchUp: false, role: "Review", tokens: 0, skipped: 0, status: "running",
      submission: "research", reflection: { input: 0, output: 0, inputLimit: 20000, outputLimit: 2000, baseInput: 0, baseOutput: 0 } });
    const charge = (input: number, output: number) => store.chargeOctie(diagnostics, runIdFor("research"), input + output, input, output);
    const memory = new Ledger(store.memory.sql);
    memory.addJob({ id: "job", discussionId: diagnostics, agent: sampleSelection, watermark: 1, submissionIds: [], tokenLimit: 700 }, Date.now());
    expect(memory.tokensSince(0)).toBe(700);
    expect(store.octieRun(diagnostics)!.reflection).toMatchObject({ input: 0, output: 0 });
    charge(9000, 400);
    charge(9000, 400);
    charge(18000, 1900);
    const run = store.octieRun(diagnostics)!;
    expect(run.tokens).toBe(19900);
    expect(capped(run)).toBe(false);
    charge(18000, 2000);
    expect(capped(store.octieRun(diagnostics)!)).toBe(true);
    charge(20000, 2000);
    expect(store.octieRun(diagnostics)!.reflection).toMatchObject({ input: 20000, output: 2000 });
    expect(store.octieBalance().used).toBe(22000);
    expect(memory.tokensSince(0)).toBe(700);
  } finally { store.close(); }
});

const file = (digit: number, name: string) => attachment(`00000000-0000-4000-8000-00000000000${digit}`, name);
const [picture, notesFile, sheet] = [file(1, "Search.png"), file(2, "Notes.pdf"), file(3, "Sheet.csv")];

/** A core with a disk that only knows which files are there. */
function withFiles(files: Attachment[]) {
  const disk = new Set(files.map(({ id }) => id));
  const stuck = new Set<string>();
  const open = () => {
    const core = Core.start({
      databasePath: databasePath(folder), scenario: scenarios["busy-workspace"], agent: new ScriptedAgent({ script: scenarios["busy-workspace"].script }), record: () => {}, onEvent: () => {},
      attachments: {
        isReadable: ({ id }) => disk.has(id),
        remove: (ids, referenced) => {
          const keep = referenced();
          return ids.filter((id) => {
            if (keep.has(id)) return false;
            if (!stuck.has(id)) disk.delete(id);
            return stuck.has(id);
          });
        },
      },
    });
    const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
    return {
      core, handle,
      save: (ideaId: string, text: string) => handle({ type: "idea.save", ideaId, projectId, text, source: null }),
      remove: (ideaId: string, canUndo: boolean) => handle({ type: "idea.remove", ideaId, canUndo }),
      draft: (text: string) => handle({ type: "prompt.save", place: { type: "idea", projectId }, text }),
      text: (ideaId: string) => core.handle({ type: "workspace.get" }).ideas.notes.find(({ id }) => id === ideaId)?.text,
    };
  };
  return { open, disk, stuck, has: (...wanted: Attachment[]) => wanted.map(({ id }) => disk.has(id)) };
}

test("an idea can hold only files, is named after the first, and is found by their names", () => {
  const { open } = withFiles([picture, notesFile]);
  const { core, handle, text } = open();
  const only = withAttachments("", [picture, notesFile]);
  handle({ type: "prompt.save", place: { type: "idea", projectId }, text: only });
  expect(handle({ type: "idea.capture", ideaId: "a", projectId, text: only })).toEqual({ status: "accepted" });
  expect(text("a")).toBe(only);
  expect(ideaTitle(only)).toBe("Search.png");
  expect(["notes search", "PDF"].map((words) => matchesSearch({ text: only, sources: [] }, words))).toEqual([true, true]);
  // The path of a stored file is nobody's word.
  expect(["octave", "attachment"].map((words) => matchesSearch({ text: only, sources: [] }, words))).toEqual([false, false]);
  core.close();
});

test("a removed file leaves the disk once the change is saved, and not while something else needs it", () => {
  const { open, has, stuck } = withFiles([picture, notesFile, sheet]);
  const { core, save, draft, handle } = open();
  save("a", withAttachments("Words", [picture, notesFile]));
  save("b", withAttachments("", [notesFile]));
  save("a", "Words");
  expect(has(picture, notesFile)).toEqual([false, true]);
  save("a", "Words again");
  save("b", "Other words");
  expect(has(notesFile)).toEqual([false]);

  // In the quick capture, which is a draft.
  draft(withAttachments("Later", [sheet]));
  stuck.add(sheet.id);
  draft("Later");
  expect(has(sheet)).toEqual([true]);
  // What could not be deleted goes with the next occasion, also when that is about another file.
  stuck.clear();
  handle({ type: "idea.discard-files", attachmentIds: [picture.id] });
  expect(has(sheet)).toEqual([false]);
  core.close();
});

test("a change that is not saved deletes nothing", () => {
  const store = new Store(databasePath(folder));
  const released: string[] = [];
  let isFailing = false;
  const accept = (work: () => WorkspaceChange[]) => {
    store.transaction(() => {
      work();
      if (isFailing) throw new Error("Disk full");
    });
    return { status: "accepted" } as const;
  };
  store.addProject({ id: "p", name: "P", color: "#000000", agentOverride: { type: "inherit" } } as never);
  const ideas = new Ideas({ store, accept, addDiscussion() { throw new Error(); }, isReadable: () => true, release: (ids) => released.push(...ids) });
  const text = withAttachments("Words", [picture]);
  ideas.handle({ type: "idea.save", ideaId: "a", projectId: "p", text, source: null });
  isFailing = true;
  expect(() => ideas.handle({ type: "idea.save", ideaId: "a", projectId: "p", text: "Words", source: null })).toThrow("Disk full");
  expect(() => ideas.handle({ type: "idea.remove", ideaId: "a", canUndo: false })).toThrow("Disk full");
  expect(store.ideas.find("a")).toMatchObject({ text, isRemoved: false });
  expect(released).toEqual([]);
  store.close();
});

test("the files of a deleted idea stay while Undo is there, and then go", () => {
  const { open, has } = withFiles([picture, notesFile, sheet]);
  const first = open();
  const text = withAttachments("Words", [picture]);
  first.save("a", text);
  first.remove("a", true);
  expect(has(picture)).toEqual([true]);
  first.handle({ type: "idea.restore", ideaId: "a" });
  expect(first.text("a")).toBe(text);
  // Undo ended, but this one had come back. So it still has its file.
  first.handle({ type: "idea.forget", ideaIds: ["a"] });
  expect(has(picture)).toEqual([true]);
  first.remove("a", true);
  first.handle({ type: "idea.forget", ideaIds: ["a", "a", "unknown"] });
  first.handle({ type: "idea.forget", ideaIds: ["a"] });
  expect(has(picture)).toEqual([false]);

  first.save("b", withAttachments("", [notesFile]));
  first.remove("b", false);
  expect(has(notesFile)).toEqual([false]);

  // Octave ended before Undo did. The next start finds a file that nothing names.
  first.save("c", withAttachments("", [sheet]));
  first.remove("c", true);
  first.core.close();
  const second = open();
  expect(second.core.referencedAttachments()).toEqual(new Set());
  second.core.close();
});

test("a discussion gets the files of all its ideas, and keeps them when the ideas are deleted", () => {
  const { open, has } = withFiles([picture, notesFile, sheet]);
  const { core, save, remove, handle } = open();
  save("a", withAttachments("Voice commands", [picture, sheet]));
  save("b", withAttachments("", [notesFile, sheet]));
  const started = handle({ type: "idea.start", discussionId: "new", projectId, ideaIds: ["a", "b"] });
  expect(started.status).toBe("accepted");
  const { body, files } = splitAttachments(started.status === "accepted" ? started.text : "");
  expect(body).toBe("Voice commands\n\nAttached: Search.png, Sheet.csv\n\n---\n\nNotes.pdf, Sheet.csv\n\n---\n\nHelp me explore these ideas together.");
  expect(files).toEqual([picture, sheet, notesFile]);

  for (const ideaId of ["a", "b"]) remove(ideaId, false);
  expect(has(picture, notesFile, sheet)).toEqual([true, true, true]);
  handle({ type: "message.submit", discussionId: "new", submissionId: "s", text: started.status === "accepted" ? started.text : "", selection: sampleSelection });
  handle({ type: "idea.discard-files", attachmentIds: [picture.id, notesFile.id, sheet.id] });
  expect(has(picture, notesFile, sheet)).toEqual([true, true, true]);
  core.close();
});

test("a file that cannot be read is named, and nothing starts until it is there or removed", () => {
  const { open, disk } = withFiles([picture]);
  const { core, save, text, handle } = open();
  const words = withAttachments("Voice commands", [picture, notesFile, sheet]);
  save("a", words);
  const begin = () => handle({ type: "idea.start", discussionId: "new", projectId, ideaIds: ["a"] });
  expect(begin()).toEqual({ status: "rejected", reason: "missing-files", names: ["Notes.pdf", "Sheet.csv"] });
  expect(text("a")).toBe(words);
  expect(handle({ type: "workspace.get" })).toMatchObject({ ideas: { links: [] } });
  expect(handle({ type: "workspace.get" }).discussions.some(({ id }) => id === "new")).toBe(false);
  for (const { id } of [notesFile, sheet]) disk.add(id);
  const started = begin();
  expect(splitAttachments(started.status === "accepted" ? started.text : "").files).toEqual([picture, notesFile, sheet]);
  expect(handle({ type: "workspace.get" }).discussions.filter(({ id }) => id === "new")).toHaveLength(1);
  core.close();
});
