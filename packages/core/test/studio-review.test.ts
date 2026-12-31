import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DesignsCommand } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Designs } from "../src/designs/designs.ts";
import { openBrainstorm, scanStudio } from "../src/designs/workspace.ts";
import { migrations } from "../src/migrations.ts";
import { Store } from "../src/store.ts";
import { sampleSelection } from "../src/sample-catalog.ts";

let root: string;
let store: Store;
let workspace: string;
let designs: Designs;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "studio-review-")));
  open(new Store(":memory:"));
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function open(opened: Store) {
  store = opened;
  store.addProject({ id: "p", name: "Sample", color: "#000", agentOverride: null }, 0);
  store.addDiscussion({ id: "d", homeProjectId: "p", title: "Test", isTitleProvisional: false, linkedProjectIds: [], closedAt: null, agent: null });
  for (const id of ["r1", "r2", "r3"]) store.addRun({ id, discussionId: "d", submissionId: id, status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null }, { connectionId: id, sessionId: null, origin: "user" });
  const projectsFolder = join(root, "projects");
  workspace = openBrainstorm(projectsFolder, "p", "d");
  designs = new Designs({ projectsFolder, store, accept: (work) => {
    store.transaction(work);
    return { status: "accepted" };
  } });
}
const write = (path: string, html: string, more: object = {}) => {
  const folder = join(workspace, "studio", path);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.html"), html);
  writeFileSync(join(folder, "design.json"), JSON.stringify({ title: path, ...more }));
};
const sync = (runId: string, final = true) => designs.sync("d", scanStudio(workspace), final, runId);
const all = () => store.designs.snapshot();
const at = (path: string) => all().revisions.find(({ studio }) => studio?.path === path)!;
const see = (...paths: string[]) => designs.handle({ type: "design.review", pages: paths.map((path) => ({ revisionId: at(path).id, digest: at(path).studio!.digest })) } satisfies DesignsCommand);
const told = (text: string) => ({ review: { title: text, changes: [{ part: "", text }] } });

test("the reviewed page stays while several replies go on, and their accounts collect", () => {
  write("cart/v1", "<p>one</p>");
  sync("r1");
  expect(all().reviewed).toEqual([]);
  see("cart/v1");
  const seen = at("cart/v1").studio!.digest;
  write("cart/v1", "<p>two</p>", told("Two"));
  sync("r2");
  write("cart/v1", "<p>three</p>", told("Three"));
  sync("r3");
  const { id, named, studio } = at("cart/v1");
  expect(named?.map(({ title }) => title)).toEqual(["Two", "Three"]);
  expect(all().reviewed).toMatchObject([{ revisionId: id, digest: seen }]);
  expect(designs.preview(id, seen, "cart/v1/index.html")).toContain("one");
  expect(designs.preview(id, studio!.digest, "cart/v1/index.html")).toContain("three");
  see("cart/v1");
  expect(at("cart/v1").named).toBeUndefined();
  expect(designs.preview(id, seen, "cart/v1/index.html")).toBeNull();
});

test("only the exact page that someone saw counts, and a new version keeps what it replaced", () => {
  write("cart/v1", "<p>one</p>");
  sync("r1");
  const old = { revisionId: at("cart/v1").id, digest: at("cart/v1").studio!.digest };
  write("cart/v1", "<p>two</p>");
  sync("r2");
  designs.handle({ type: "design.review", pages: [old] });
  expect(all().reviewed).toEqual([]);
  see("cart/v1");
  write("cart/v2", "<p>three</p>", { parent: "cart/v1" });
  sync("r3");
  expect(all().reviewed!.map(({ number }) => number)).toEqual([1]);
  see("cart/v2");
  expect(all().reviewed!.map(({ number }) => number)).toEqual([1, 2]);
});

test("approving and commenting are reviewing, and a comment beside the pages is not", () => {
  for (const path of ["a/v1", "b/v1", "c/v1"]) write(path, `<p>${path}</p>`);
  sync("r1");
  designs.handle({ type: "design.approve", revisionId: at("a/v1").id, approvalId: "mark" });
  const comment = (path: string, target: Extract<DesignsCommand, { type: "design-comment.save" }>["comment"]["target"]) =>
    designs.handle({ type: "design-comment.save", comment: { id: path, discussionId: "d", revisionId: at(path).id, digest: at(path).studio!.digest, target, text: "Larger" } });
  comment("b/v1", { trail: ["Text"], selector: "p", words: null, point: null, snippet: "<p>" });
  comment("c/v1", { spot: "missing", name: "Beside c", x: 10, y: 10 });
  expect(all().reviewed!.map(({ title }) => title)).toEqual(["a/v1", "b/v1"]);
  expect(all().approvals).toHaveLength(1);
});

test("the map follows its file, and survives while that is being written", () => {
  const file = () => join(workspace, "studio", "map.json");
  const planned = (title: string) => JSON.stringify({ planned: [{ id: "receipt", title, flows: [{ name: "Buy", order: 2 }] }] });
  write("cart/v1", "<p>one</p>");
  writeFileSync(file(), planned("Receipt"));
  sync("r1");
  expect(all().maps!["d"]!.planned).toMatchObject([{ id: "receipt", title: "Receipt" }]);
  writeFileSync(file(), "{");
  sync("r2");
  expect(all().maps!["d"]!.planned).toHaveLength(1);
  expect(all().invalidStudioPaths!["d"]).toEqual(["map.json"]);
  rmSync(file());
  sync("r3", false);
  expect(all().maps!["d"]!.planned).toHaveLength(1);
  sync("r3");
  expect(all().maps).toEqual({});
});

test("answers stay answered", () => {
  const answer = () => designs.handle({ type: "design.answer", discussionId: "d", questions: ["Which?"] });
  answer();
  answer();
  expect(all().answered).toEqual([{ discussionId: "d", question: "Which?" }]);
  expect(designs.handle({ type: "design.answer", discussionId: "x", questions: ["Which?"] })).toMatchObject({ status: "rejected" });
});

test("nothing that was there before this version is new, and it can still be compared later", () => {
  store.close();
  const path = join(root, "octave.db");
  const before = migrations.findIndex((sql) => sql.includes("CREATE TABLE studio_maps"));
  const old = new Store(path, migrations.slice(0, before));
  old.addProject({ id: "p", name: "Sample", color: "#000", agentOverride: null }, 0);
  old.addDiscussion({ id: "d", homeProjectId: "p", title: "Test", isTitleProvisional: false, linkedProjectIds: [], closedAt: null, agent: null });
  old.close();
  // The store of today cannot write with the tables of then.
  const database = new DatabaseSync(path);
  database.exec("INSERT INTO design_directions (id, discussion_id, position) VALUES ('a', 'd', 0)");
  database.exec("INSERT INTO design_revisions (id, direction_id, number, title, source_kind, html, created_at) VALUES ('one', 'a', 1, 'Cart', 'paste', '<p>then</p>', '2026-01-01')");
  database.close();
  store = new Store(path);
  expect(store.designs.snapshot().reviewed).toEqual([{ revisionId: "one", directionId: "a", number: 1, digest: null, title: "Cart" }]);
  expect(store.designs.reviewedHtml("one")).toBe("<p>then</p>");
});
