import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { designFlows } from "@octave/contracts";
import { expect, test } from "vitest";
import { setAsideMigration } from "../src/designs/migration.ts";
import { Store } from "../src/store.ts";
import { folder, start, type Connection } from "./memory/support.ts";
import { stepsBefore } from "./support/database.ts";

const open = () => start({ hasFolder: true });
type App = ReturnType<typeof open>;
type Place = { type: "separate" } | { type: "branch" | "iterate"; baseId: string };

const designs = (app: App) => app.handle({ type: "workspace.get" }).designs;
const aside = (app: App) => designs(app).revisions.filter(({ isSetAside }) => isSetAside).map(({ id }) => id);
const choose = (app: App, revisionId: string, isSetAside: boolean) => app.handle({ type: "design.set-aside", revisionId, isSetAside });
const call = (connection: Connection, input: unknown) => connection.run.studioTool!.call(input);

/** A, B and C for one screen. B has a second version. */
function withVariants() {
  const app = open();
  const add = (revisionId: string, place: Place) => app.handle({ type: "design.add", discussionId: "sidebar", revisionId, title: `Title ${revisionId}`, html: `<p>${revisionId}</p>`, source: { kind: "paste" }, place });
  add("a1", { type: "separate" });
  add("b1", { type: "branch", baseId: "a1" });
  add("c1", { type: "branch", baseId: "a1" });
  add("b2", { type: "iterate", baseId: "b1" });
  return app;
}

test("the agent sets one aside after the words of the person, and nothing else changes", () => {
  const app = withVariants();
  const before = designs(app);
  const agent = app.submit("Keep B and drop A");
  expect(agent.run.studioNote).toContain('A1 · no file · "Title a1" · in consideration');
  expect(call(agent, { setAside: ["A1"] })).toEqual({ text: "Set aside now: A1. In consideration: B1, C1, B2.", isError: false });
  const after = designs(app);
  expect(aside(app)).toEqual(["a1"]);
  expect(after.revisions.map(({ isSetAside: _, ...revision }) => revision)).toEqual(before.revisions);
  expect(after.approvals).toEqual([]);
  expect(designFlows(after, "sidebar").screens[0]!.current.id).toBe(designFlows(before, "sidebar").screens[0]!.current.id);
  expect(app.events.at(-1)).toMatchObject({ type: "design.synced" });

  // Nothing new happens the second time.
  const count = app.events.length;
  expect(call(agent, { setAside: ["a1"] }).isError).toBe(false);
  expect(app.events).toHaveLength(count);
  agent.complete();
  expect(call(agent, { bringBack: ["A1"] })).toMatchObject({ isError: true });
  expect(aside(app)).toEqual(["a1"]);
  app.core.close();

  const again = open();
  expect(aside(again)).toEqual(["a1"]);
  again.core.close();
});

test("a letter means all its versions, and a wrong name does not lose the right ones", () => {
  const app = withVariants();
  const agent = app.submit("Neither B nor that other one");
  expect(call(agent, { setAside: ["B", "Z9"] })).toEqual({ text: 'There is no mockup "Z9". Set aside now: B1, B2. In consideration: A1, C1.', isError: true });
  expect(call(agent, { setAside: ["A1"], bringBack: ["A1", "B1"] })).toMatchObject({ isError: true });
  expect(aside(app)).toEqual(["a1", "b2"]);
  for (const input of [undefined, null, [], {}, { setAside: "A1" }, { setAside: [1] }, { setAside: ["A1"], approve: ["B1"] }]) expect(call(agent, input)).toMatchObject({ isError: true });
  expect(aside(app)).toEqual(["a1", "b2"]);
  app.core.close();
});

test("the person sets aside and brings back any of them, and an agent cannot undo that until there is a new message", () => {
  const app = withVariants();
  const agent = app.submit("Let us refine B");
  // On its way to the agent before the choice, so it says nothing about it.
  app.steer(agent, "earlier", "Larger headings, please");
  call(agent, { setAside: ["A1", "C1"] });
  expect(choose(app, "a1", false)).toEqual({ status: "accepted" });
  expect(choose(app, "b1", true)).toEqual({ status: "accepted" });
  expect(aside(app)).toEqual(["b1", "c1"]);
  expect(call(agent, { setAside: ["A1"], bringBack: ["B1"] })).toMatchObject({ isError: true, text: expect.stringContaining("The person brought A1 back") as unknown });
  agent.settle("earlier", "steer-read");
  expect(call(agent, { setAside: ["A1"] })).toMatchObject({ isError: true });
  expect(aside(app)).toEqual(["b1", "c1"]);

  app.steer(agent, "later", "No, A is really out");
  expect(call(agent, { setAside: ["A1"] })).toMatchObject({ isError: true });
  agent.settle("later", "steer-read");
  // It has to say which words it means, and they have to be there.
  for (const newFeedback of [undefined, "", "Larger headings, please", "A is out"]) expect(call(agent, { setAside: ["A1"], ...(newFeedback !== undefined && { newFeedback }) })).toMatchObject({ isError: true });
  expect(call(agent, { setAside: ["A1"], newFeedback: "a is really  out" }).isError).toBe(false);
  expect(aside(app)).toEqual(["a1", "b1", "c1"]);
  choose(app, "a1", false);
  agent.say();
  agent.complete();
  app.core.close();

  const again = open();
  const next = again.submit("And smaller buttons", { id: "next" });
  expect(next.run.studioNote).toMatch(/A1 .* brought back by the person/);
  expect(next.run.studioNote).toMatch(/B1 .* set aside by the person/);
  expect(next.run.studioNote).toMatch(/C1 .* · set aside$/m);
  again.core.close();
});

test("an approved mockup stays in consideration, and approving or trying one brings it back", () => {
  const app = withVariants();
  choose(app, "a1", true);
  choose(app, "c1", true);
  app.handle({ type: "design.approve", approvalId: "approval", revisionId: "a1" });
  app.handle({ type: "design.organize", revisionId: "c1", operation: "try", target: "" });
  expect(aside(app)).toEqual([]);
  expect(choose(app, "a1", true)).toEqual({ status: "rejected", reason: "approved" });
  expect(choose(app, "gone", true)).toEqual({ status: "rejected", reason: "unknown-revision" });
  const agent = app.submit("Drop A");
  expect(call(agent, { setAside: ["A1"] })).toMatchObject({ isError: true, text: expect.stringContaining("A1 is approved") as unknown });
  expect(aside(app)).toEqual([]);
  app.core.close();
});

test("a thread shares the Studio of its discussion, and other discussions have no part in it", () => {
  const app = withVariants();
  app.handle({ type: "discussion.create", discussionId: "thread", projectId: "octave", title: "Which one", focus: { mainId: "sidebar", question: "Which one?" } });
  const agent = app.submit("C is out", { discussionId: "thread" });
  expect(call(agent, { setAside: ["C1"] }).isError).toBe(false);
  expect(aside(app)).toEqual(["c1"]);
  const other = app.submit("Hello", { discussionId: "redesign" });
  expect(other.run.studioNote).toBeUndefined();
  expect(call(other, { bringBack: ["C1"] })).toMatchObject({ isError: true });
  expect(aside(app)).toEqual(["c1"]);
  app.core.close();
});

test("files are named by their folder, and an edit keeps the mark", () => {
  const app = open();
  const write = (slug: string, text: string, metadata: object = {}) => {
    const path = join(folder, "projects", "octave", "discussions", "sidebar", "workspace", "studio", slug, "v1");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "index.html"), text);
    writeFileSync(join(path, "design.json"), JSON.stringify({ title: slug, ...metadata }));
  };
  const first = app.submit("Two ideas");
  expect(first.run.studioNote).toBeUndefined();
  write("list", "<p>List</p>");
  write("tiles", "<p>Tiles</p>", { parent: "list/v1" });
  first.say();
  first.complete();
  const second = app.submit("Go on with the tiles");
  expect(second.run.studioNote).toContain('A1 · ./studio/list/v1 · "list" · in consideration');
  expect(call(second, { setAside: ["./studio/list/v1/index.html"] }).isError).toBe(false);
  const [listed] = aside(app);
  write("list", "<p>Changed</p>");
  second.say();
  second.complete();
  expect(aside(app)).toEqual([listed]);
  expect(app.core.designOf(listed!)!.html).toContain("Changed");
  app.core.close();
});

test("a profile from before has all its mockups in consideration", () => {
  const file = join(folder, "old.db");
  new Store(file, stepsBefore(setAsideMigration)).close();
  const database = new DatabaseSync(file);
  database.exec(`INSERT INTO projects (id, name, color, position) VALUES ('p', 'Project', '#000', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'Discussion', 'p', 0);
    INSERT INTO design_directions (id, discussion_id, position) VALUES ('a', 'd', 0), ('b', 'd', 1);
    INSERT INTO design_revisions (id, direction_id, number, parent_id, title, source_kind, html, created_at) VALUES
      ('list', 'a', 1, NULL, 'List', 'paste', '<p>List</p>', '2026-01-01'), ('grid', 'b', 1, 'list', 'Grid', 'branch', '<p>Grid</p>', '2026-01-02')`);
  database.close();
  const store = new Store(file);
  const { revisions } = store.designs.snapshot();
  expect(revisions.map(({ id, title, isSetAside = false }) => ({ id, title, isSetAside, html: store.designs.html(id), choice: store.designs.personChoice(id) }))).toEqual([
    { id: "list", title: "List", isSetAside: false, html: "<p>List</p>", choice: undefined },
    { id: "grid", title: "Grid", isSetAside: false, html: "<p>Grid</p>", choice: undefined },
  ]);
  store.close();
});
