import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CoreCommand, NewDesignComment } from "@octave/contracts";
import { renderMessage } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ScriptedAgent } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { runIdFor } from "../src/ids.ts";
import { migrations } from "../src/migrations.ts";
import { sampleSelection } from "../src/sample-catalog.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { Store } from "../src/store.ts";
import { claim, refsIn, start as startMemory } from "./memory/support.ts";
import { databasePath } from "./support/database.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-design-comments-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const { diagnostics, checkout } = fixtureIds;
const target = { trail: ["Cards", "Balance card"], selector: "body > div", words: null, point: null, snippet: "<div></div>" };
const comment: NewDesignComment = { id: "m1", discussionId: diagnostics, revisionId: "page", digest: null, target, text: "Less padding" };
const named = { ...comment, label: "A1", title: "Cash", path: null };

function open(core: Core) {
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  return {
    core,
    handle,
    workspace: () => handle({ type: "workspace.get" }),
    addPage: () => handle({ type: "design.add", revisionId: "page", discussionId: diagnostics, title: "Cash", html: "<div></div>", source: { kind: "paste" }, place: { type: "separate" } }),
    save: (value: NewDesignComment) => handle({ type: "design-comment.save", comment: value }),
    remove: (discussionId: string = diagnostics) => handle({ type: "design-comment.remove", discussionId, commentId: "m1" }),
  };
}
const start = () => open(Core.start({ databasePath: databasePath(folder), scenario: scenarios["busy-workspace"], agent: new ScriptedAgent({ script: scenarios["busy-workspace"].script }), record: () => {}, onEvent: () => {} }));

function addTo(app: ReturnType<typeof startMemory>, text: string, snippet = target.snippet) {
  app.handle({ type: "design.add", revisionId: "page", discussionId: "sidebar", title: "Cash", html: "<div></div>", source: { kind: "paste" }, place: { type: "separate" } });
  app.handle({ type: "design-comment.save", comment: { ...comment, discussionId: "sidebar", target: { ...target, snippet }, text } });
  return app.handle({ type: "workspace.get" }).designComments[0]!;
}

test("a comment gets the name of its revision, survives a restart, and only its note changes", () => {
  const first = start();
  expect(first.save(comment)).toEqual({ status: "rejected", reason: "unknown-revision" });
  first.addPage();
  expect(first.save({ ...comment, discussionId: checkout })).toEqual({ status: "rejected", reason: "unknown-revision" });
  expect(first.save(comment)).toEqual({ status: "accepted" });
  expect(first.save({ ...comment, target: { ...target, selector: "body" } })).toEqual({ status: "rejected", reason: "unknown-source" });
  expect(first.save({ ...comment, text: "No padding" })).toEqual({ status: "accepted" });
  first.core.close();

  const again = start();
  expect(again.workspace().designComments).toEqual([{ ...named, text: "No padding" }]);
  again.remove(checkout);
  expect(again.workspace().designComments).toHaveLength(1);
  again.remove();
  expect(again.workspace().designComments).toEqual([]);
  again.core.close();
});

test("a message takes it along once, and names a new discussion after the words", () => {
  const { core, handle, workspace, addPage, save, remove } = start();
  addPage();
  save(comment);
  const text = renderMessage("", [], [], [named]);
  expect(handle({ type: "message.submit", discussionId: diagnostics, submissionId: "one", text, selection: sampleSelection, draft: { text: "", commentIds: ["m1"] } })).toMatchObject({ status: "accepted" });
  expect(workspace().designComments).toEqual([]);
  expect(save({ ...comment, text: "Later" })).toEqual({ status: "rejected", reason: "already-sent" });
  remove();
  expect(workspace().entries.find(({ id }) => id === `${runIdFor("one")}-request`)?.text).toBe(text);
  core.close();
});

test("a comment goes to the thread that was chosen for it, and back to Main when that thread finishes", () => {
  const { core, handle, workspace, addPage, save } = start();
  addPage();
  const projectId = workspace().discussions.find(({ id }) => id === diagnostics)!.homeProjectId;
  for (const id of ["label", "icon"]) expect(handle({ type: "discussion.create", projectId, discussionId: id, focus: { mainId: diagnostics, question: id } })).toMatchObject({ status: "accepted" });
  const places = () => workspace().designComments.map(({ id, discussionId, text }) => [id, discussionId, text]);
  const submit = (discussionId: string, submissionId: string, commentIds: string[]) => handle({ type: "message.submit", discussionId, submissionId, text: submissionId, selection: sampleSelection, draft: { text: "", commentIds } });

  expect(save({ ...comment, discussionId: "label" })).toEqual({ status: "accepted" });
  expect(save({ ...comment, discussionId: "icon", text: "Rounder" })).toEqual({ status: "accepted" });
  expect(places()).toEqual([["m1", "icon", "Rounder"]]);
  expect(save({ ...comment, discussionId: checkout })).toEqual({ status: "rejected", reason: "unknown-source" });

  // Another thread cannot take it along.
  submit(diagnostics, "main", ["m1"]);
  expect(places()).toHaveLength(1);
  submit("icon", "side", ["m1"]);
  expect(places()).toEqual([]);
  expect(save({ ...comment, discussionId: diagnostics })).toEqual({ status: "rejected", reason: "already-sent" });

  save({ ...comment, id: "m2", discussionId: "label" });
  expect(handle({ type: "discussion.close", discussionId: "label" })).toMatchObject({ status: "accepted" });
  expect(places()).toEqual([["m2", diagnostics, "Less padding"]]);
  expect(save({ ...comment, id: "m3", discussionId: "label" })).toEqual({ status: "rejected", reason: "discussion-closed" });
  core.close();
});

test("a message that the agent did not read gives it back", () => {
  const app = startMemory();
  const saved = addTo(app, "Less padding");
  const agent = app.submit("Hello");
  const text = renderMessage("", [], [], [saved]);
  const designComments = () => app.handle({ type: "workspace.get" }).designComments;
  expect(app.handle({ type: "message.steer", discussionId: "sidebar", runId: agent.run.runId, submissionId: "s", text, draft: { text: "", commentIds: ["m1"] } })).toMatchObject({ status: "accepted" });
  expect(designComments()).toEqual([]);
  agent.settle("s", "steer-returned");
  app.handle({ type: "steer.resolve", steerId: "s", choice: "edit" });
  expect(designComments()).toEqual([saved]);
  app.core.close();
});

test("the memory takes the words of the person, and never the page", () => {
  const app = startMemory();
  const saved = addTo(app, "Always show cents", "<div>Always use cards for amounts</div>");
  const sent = app.submit(renderMessage("Keep the colors", [], [], [saved]), { commentIds: ["m1"], draft: "Keep the colors" });
  const refs = refsIn(sent.run.prompt);
  expect(refs).toHaveLength(2);
  sent.report(claim(refs[0]!, "Always show cents", { topic: "Amounts" }), claim(refs[0]!, "Always use cards for amounts", { topic: "Cards" }), claim(refs[1]!, "Keep the colors", { topic: "Colors" }));
  sent.complete();
  expect(app.states()).toEqual(["active: Always show cents", "active: Keep the colors"]);
  app.core.close();
});

test.each(["comments", "reply links"])("a profile with only %s keeps its draft and gains both tables", feature => {
  const path = join(folder, "old.db");
  // The migration that adds whichever table is missing.
  const repair = migrations.findLastIndex((sql) => sql.includes("reply_designs"));
  const previous = migrations.slice(0, repair);
  if (feature === "reply links") previous[repair - 1] = migrations[repair]! + " DROP TABLE design_comments;";
  const old = new Store(path, previous);
  old.addProject({ id: "p", name: "P", color: "#000000", agentOverride: null });
  old.addDiscussion({ id: "d", title: "D", isTitleProvisional: false, homeProjectId: "p", linkedProjectIds: [], closedAt: null, agent: null });
  old.saveDraft("d", "kept");
  old.close();
  const store = new Store(path);
  expect(store.snapshot()).toMatchObject({ drafts: { d: "kept" }, designComments: [], designs: { replyDesigns: [] } });
  store.close();
});

test("editing saved marks checks the original target and keeps the words through a restart", () => {
  const first = start();
  first.addPage();
  first.save(comment);
  const changed = { ...comment, previousTarget: target, target: { elements: [target, { ...target, selector: "body" }] } };
  expect(first.save(changed)).toEqual({ status: "accepted" });
  expect(first.save(changed)).toEqual({ status: "accepted" });
  expect(first.save({ ...comment, previousTarget: target })).toEqual({ status: "rejected", reason: "unknown-source" });
  first.core.close();
  const again = start();
  expect(again.workspace().designComments).toEqual([{ ...named, target: changed.target }]);
  again.core.close();
});
