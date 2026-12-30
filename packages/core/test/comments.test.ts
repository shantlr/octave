import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { renderMessage, type CoreCommand, type PassageComment, type WorkspaceEvent } from "@octave/contracts";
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
  folder = mkdtempSync(join(tmpdir(), "octave-comments-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const { diagnostics, checkout, checkoutSubmission } = fixtureIds;
const entryId = `${runIdFor("one")}-reply`;
/** On "Noted." in the short sample reply. */
const comment: PassageComment = { id: "c1", discussionId: diagnostics, entryId, start: 0, end: 6, quote: "Noted.", place: 1, places: 1, text: "Where?" };
const second: PassageComment = { ...comment, id: "c2", start: 7, end: 11, quote: "This", text: "Which one?" };

function start() {
  const events: WorkspaceEvent[] = [];
  const agent = new ScriptedAgent({ script: scenarios["busy-workspace"].script });
  const core = Core.start({ databasePath: databasePath(folder), scenario: scenarios["busy-workspace"], agent, record: () => {}, onEvent: (event) => events.push(event) });
  const handle = <Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>) => core.handle(command);
  return {
    core,
    agent,
    events,
    handle,
    workspace: () => handle({ type: "workspace.get" }),
    save: (value: PassageComment) => handle({ type: "comment.save", comment: value }),
    submit: (submissionId: string, text: string, commentIds: string[] = [], typed = text) => handle({ type: "message.submit", discussionId: diagnostics, submissionId, text, selection: sampleSelection, draft: { text: typed, commentIds } }),
    finish: (submissionId: string) => {
      for (let step = 0; step < 4; step += 1) agent.deliver(runIdFor(submissionId));
    },
  };
}

/** One finished reply in the diagnostics discussion. */
function startWithReply() {
  const octave = start();
  octave.submit("one", "Hello");
  octave.finish("one");
  return octave;
}

test("comments come back after a restart, and only their note changes", () => {
  const first = startWithReply();
  expect(first.save(comment)).toEqual({ status: "accepted" });
  expect(first.save(second)).toEqual({ status: "accepted" });
  expect(first.save({ ...comment, text: "Where exactly?" })).toEqual({ status: "accepted" });
  expect(first.save({ ...comment, start: 7, end: 13 })).toEqual({ status: "rejected", reason: "unknown-source" });
  first.core.close();

  const again = start();
  expect(again.workspace().comments).toEqual([{ ...comment, text: "Where exactly?" }, second]);
  expect(again.handle({ type: "comment.remove", discussionId: checkout, commentId: "c1" })).toEqual({ status: "accepted" });
  expect(again.workspace().comments).toHaveLength(2);
  again.handle({ type: "comment.remove", discussionId: diagnostics, commentId: "c1" });
  again.handle({ type: "comment.remove", discussionId: diagnostics, commentId: "c1" });
  expect(again.events.filter(({ type }) => type === "comments.removed")).toHaveLength(1);
  expect(again.workspace().comments).toEqual([second]);
  again.core.close();
});

test("comments accept streaming and older agent replies in the same discussion", () => {
  const { core, save, submit, agent } = startWithReply();
  const rejected = { status: "rejected", reason: "unknown-source" };
  expect(save({ ...comment, discussionId: "missing" })).toEqual({ status: "rejected", reason: "unknown-discussion" });
  expect(save({ ...comment, discussionId: checkout })).toEqual(rejected);
  expect(save({ ...comment, entryId: "missing" })).toEqual(rejected);
  expect(save({ ...comment, entryId: `${runIdFor("one")}-request` })).toEqual(rejected);
  submit("two", "More");
  agent.deliver(runIdFor("two"));
  expect(save({ ...comment, id: "live", entryId: `${runIdFor("two")}-reply` })).toEqual({ status: "accepted" });
  // An older reply can be reviewed meanwhile.
  expect(save(comment)).toEqual({ status: "accepted" });
  core.close();
});

test("a message takes its comments along once, and what was sent stays", () => {
  const { core, handle, workspace, save, submit, finish, events, agent } = startWithReply();
  save(comment);
  save(second);
  handle({ type: "draft.save", discussionId: diagnostics, text: "In general" });
  const text = renderMessage("In general", [comment]);
  expect(submit("two", text, ["c1"], "In general")).toMatchObject({ status: "accepted", duplicate: false });
  expect(submit("two", text, ["c1"], "In general")).toMatchObject({ status: "accepted", duplicate: true });
  expect(workspace().comments).toEqual([second]);
  expect(workspace().drafts[diagnostics]).toBeUndefined();
  expect(events.filter(({ type }) => type === "comments.removed")).toMatchObject([{ commentIds: ["c1"] }]);
  expect(agent.stats.connections).toBe(3);
  finish("two");

  expect(save({ ...comment, text: "Something else" })).toEqual({ status: "rejected", reason: "already-sent" });
  handle({ type: "comment.remove", discussionId: diagnostics, commentId: "c1" });
  expect(workspace().entries.find(({ id }) => id === `${runIdFor("two")}-request`)?.text).toBe("> Noted.\n\nWhere?\n\n---\n\nIn general");
  core.close();
});

test("a refused message keeps its comments, and a message elsewhere cannot take them", () => {
  const { core, handle, workspace, save, submit } = startWithReply();
  save(comment);
  submit("two", "Working");
  expect(submit("three", "> Noted.", ["c1"], "")).toEqual({ status: "rejected", reason: "run-active" });
  handle({ type: "run.cancel", runId: runIdFor(checkoutSubmission) });
  handle({ type: "project.create", projectId: "p", discussionId: "other", name: "Other", color: "#6d5bd0", agentOverride: null });
  expect(handle({ type: "message.submit", discussionId: "other", submissionId: "four", text: "Hello", selection: sampleSelection, draft: { text: "", commentIds: ["c1"] } })).toMatchObject({ status: "accepted" });
  expect(workspace().comments).toEqual([comment]);
  core.close();
});

test("a profile from the version before keeps its data and can have comments", () => {
  const path = join(folder, "old.db");
  const old = new Store(path, migrations.slice(0, 5));
  old.addProject({ id: "p", name: "P", color: "#000000", agentOverride: null });
  old.addDiscussion({ id: "d", title: "D", isTitleProvisional: false, homeProjectId: "p", linkedProjectIds: [], closedAt: null, agent: null });
  old.saveDraft("d", "kept");
  old.close();
  const store = new Store(path);
  expect(store.snapshot()).toMatchObject({ drafts: { d: "kept" }, comments: [] });
  store.close();
  const database = new DatabaseSync(path);
  expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: migrations.length });
  database.close();
});
