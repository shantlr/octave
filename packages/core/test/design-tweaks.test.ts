import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TweakCommit } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Designs } from "../src/designs/designs.ts";
import { openBrainstorm, scanStudio } from "../src/designs/workspace.ts";
import { migrations } from "../src/migrations.ts";
import { Store } from "../src/store.ts";
import { folder as profile, start } from "./memory/support.ts";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "octave-tweaks-")));
});
afterEach(() => rmSync(root, { recursive: true }));

const tweaks = [{ id: "rows", name: "Rows", sliders: [{ name: "Padding", variable: "--padding", min: 4, max: 30, unit: "px", value: 15 }] }];

function write(workspace: string, metadata: object) {
  const folder = join(workspace, "studio", "list", "v1");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.html"), "<p>List</p>");
  writeFileSync(join(folder, "design.json"), JSON.stringify({ title: "List", ...metadata }));
}

/** What a run does when the agent changed files. Only one connection may be open, so the app has to be closed. */
function sync(workspace: string) {
  const store = new Store(join(profile, "octave.db"));
  new Designs({ store, accept: (work) => (work(), { status: "accepted" }) }).sync("sidebar", scanStudio(workspace));
  const [revision] = store.designs.snapshot().revisions;
  store.close();
  return revision;
}

/** An app with one page whose rows can be adjusted. */
function open() {
  start().core.close();
  const workspace = openBrainstorm(join(root, "projects"), "p", "sidebar");
  write(workspace, { tweaks });
  const revision = sync(workspace)!;
  const commit: TweakCommit = { revisionId: revision.id, part: "rows", settings: { alternative: null, sliders: { "--padding": 9 } } };
  return { app: start(), workspace, revision, commit, draft: { text: "", commentIds: [], commit } };
}
const commitsOf = (app: ReturnType<typeof start>) => app.handle({ type: "workspace.get" }).designs.commits;

test("the parts of a page come from its design.json, and a wrong description is reported without hiding the page", () => {
  const workspace = openBrainstorm(join(root, "projects"), "p", "d");
  write(workspace, { tweaks });
  expect(scanStudio(workspace).pages[0]!.tweaks).toMatchObject([{ id: "rows", sliders: [{ step: 1 }] }]);
  write(workspace, { tweaks: [{ id: "rows" }] });
  const { pages, invalid } = scanStudio(workspace);
  expect(pages).toHaveLength(1);
  expect(pages[0]!.tweaks).toBeUndefined();
  expect([...invalid]).toEqual(["list/v1 (tweaks)"]);
});

test("a message settles a part once, and that outlives a changed page", () => {
  const { app, workspace, revision, commit, draft } = open();
  expect(revision.tweaks).toHaveLength(1);
  const submit = (submissionId: string, change: Partial<TweakCommit> = {}, discussionId = "sidebar") =>
    app.handle({ type: "message.submit", discussionId, submissionId, text: submissionId, selection: { backendId: "claude-code", modelId: null, thinkingId: null }, draft: { ...draft, commit: { ...commit, ...change } } });
  expect(submit("gone", { part: "gone" })).toEqual({ status: "rejected", reason: "part-settled" });
  expect(submit("elsewhere", {}, "redesign")).toEqual({ status: "rejected", reason: "part-settled" });
  expect(submit("one")).toMatchObject({ status: "accepted", duplicate: false });
  expect(commitsOf(app)).toEqual([commit]);
  expect(app.events.some((event) => event.type === "design.synced" && event.designs.commits?.length === 1)).toBe(true);
  // The answer to the first was lost.
  expect(submit("one")).toMatchObject({ status: "accepted", duplicate: true });
  app.core.close();

  write(workspace, { title: "Changed", tweaks });
  expect(sync(workspace)).toMatchObject({ id: revision.id, title: "Changed" });
  const again = start();
  expect(commitsOf(again)).toEqual([commit]);
  again.core.close();

  rmSync(join(workspace, "studio", "list"), { recursive: true });
  expect(sync(workspace)).toBeUndefined();
  const last = start();
  expect(commitsOf(last)).toEqual([]);
  last.core.close();
});

test("a part opens again when its message comes back unread, and stays settled when that is sent again", () => {
  const { app, commit, draft } = open();
  const agent = app.submit("Hello");
  const steer = (submissionId: string) => app.handle({ type: "message.steer", discussionId: "sidebar", runId: agent.run.runId, submissionId, text: `Commit ${submissionId}`, draft });
  expect(steer("s1")).toMatchObject({ status: "accepted" });
  expect(commitsOf(app)).toEqual([commit]);
  expect(steer("s2")).toEqual({ status: "rejected", reason: "part-settled" });

  agent.settle("s1", "steer-returned");
  expect(app.handle({ type: "steer.resend", steerId: "s1", selection: null })).toMatchObject({ status: "accepted" });
  expect(commitsOf(app)).toEqual([commit]);
  const again = app.handle({ type: "workspace.get" }).steers[0]!.id;
  agent.settle(again, "steer-returned");
  app.handle({ type: "steer.resolve", steerId: again, choice: "discard" });
  expect(commitsOf(app)).toEqual([]);

  expect(steer("s3")).toMatchObject({ status: "accepted" });
  agent.settle("s3", "steer-read");
  expect(app.handle({ type: "steer.resolve", steerId: "s3", choice: "discard" })).toEqual({ status: "rejected", reason: "already-resolved" });
  expect(commitsOf(app)).toEqual([commit]);
  app.core.close();
});

test("a profile from before keeps its pages", () => {
  const file = join(root, "old.db");
  const old = new Store(file, migrations.slice(0, migrations.findIndex((sql) => sql.includes("CREATE TABLE design_commits"))));
  old.addProject({ id: "p", name: "Sample", color: "#000", agentOverride: null }, 0);
  old.addDiscussion({ id: "d", homeProjectId: "p", title: "Test", isTitleProvisional: false, linkedProjectIds: [], closedAt: null, agent: null });
  old.close();
  // The store of today cannot write designs with the tables of then.
  const database = new DatabaseSync(file);
  database.exec("INSERT INTO design_directions (id, discussion_id, position) VALUES ('a', 'd', 0)");
  database.exec("INSERT INTO design_revisions (id, direction_id, number, title, source_kind, html, created_at) VALUES ('one', 'a', 1, 'List', 'paste', '<p>then</p>', '2026-01-01')");
  database.close();
  const store = new Store(file);
  const { revisions, commits } = store.designs.snapshot();
  expect(revisions).toMatchObject([{ id: "one", directionId: "a", number: 1, title: "List" }]);
  expect(revisions[0]!.tweaks).toBeUndefined();
  expect(commits).toEqual([]);
  expect(store.designs.html("one")).toBe("<p>then</p>");
  store.close();
});
