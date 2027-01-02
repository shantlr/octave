import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { designFlows, type DesignsCommand } from "@octave/contracts";
import { afterEach, beforeEach, expect, test } from "vitest";
import { planningContext } from "../src/brief/planning.ts";
import { Designs } from "../src/designs/designs.ts";
import { openBrainstorm, scanStudio } from "../src/designs/workspace.ts";
import { Store } from "../src/store.ts";

let root: string;
let store: Store;
let workspace: string;
let designs: Designs;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "studio-context-")));
  store = new Store(":memory:");
  store.addProject({ id: "p", name: "Sample", color: "#000", agentOverride: null }, 0);
  store.addDiscussion({ id: "d", homeProjectId: "p", title: "Test", isTitleProvisional: false, linkedProjectIds: [], closedAt: null, agent: null });
  const projectsFolder = join(root, "projects");
  workspace = openBrainstorm(projectsFolder, "p", "d");
  designs = new Designs({ projectsFolder, store, accept: (work) => {
    store.transaction(work);
    return { status: "accepted" };
  } });
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const file = (path: string, name: string) => join(workspace, "studio", path, name);
const describe = (path: string, more: object = {}) => {
  mkdirSync(join(workspace, "studio", path), { recursive: true });
  writeFileSync(file(path, "design.json"), JSON.stringify({ title: path, ...more }));
};
const write = (path: string, html: string, more: object = {}) => {
  describe(path, more);
  writeFileSync(file(path, "index.html"), html);
};
const sync = (final = true) => designs.sync("d", scanStudio(workspace), final);
const all = () => store.designs.snapshot();
const at = (path: string) => all().revisions.find(({ studio }) => studio?.path === path)!;
const approve = (path: string) => designs.handle({ type: "design.approve", revisionId: at(path).id, approvalId: `mark-${path}` } satisfies DesignsCommand);
const flows = () => designFlows(all(), "d");
const planned = () => all().maps?.["d"]?.planned ?? [];
const flow = (order: number) => ({ flows: [{ name: "Merge", order, action: "Go on", change: "" }] });
const context = { role: "context" };
const isNew = (path: string) => all().reviewed!.find(({ revisionId }) => revisionId === at(path).id)?.digest !== at(path).studio!.digest;

test("a context screen has nothing to review or approve, and the one design stays as it was", () => {
  write("notice/v1", "<p>notice</p>", flow(1));
  for (const [index, path] of ["session/v1", "review/v1", "merge/v1"].entries()) write(path, `<p>${path}</p>`, { ...flow(index + 2), ...context });
  sync();
  expect(["notice/v1", "session/v1", "review/v1", "merge/v1"].map(isNew)).toEqual([true, false, false, false]);
  expect(approve("session/v1")).toEqual({ status: "rejected", reason: "context" });
  expect(approve("notice/v1")).toEqual({ status: "accepted" });
  const { screens, proposals, approved } = flows();
  expect([screens.length, proposals.length, approved.map(({ title }) => title)]).toEqual([4, 1, ["notice/v1"]]);
  // Nobody builds a screen that only pictures the flow.
  expect(JSON.parse(planningContext(store, "d")).mockups).toEqual([expect.objectContaining({ title: "notice/v1" })]);
  expect(designs.variantNote("d")).toContain("context, shows the flow without a change");
});

test("a change on a context screen is compared with what the flow showed before", () => {
  write("session/v1", "<p>today</p>", context);
  sync();
  const before = at("session/v1").studio!.digest;
  write("session/v1", "<p>proposed</p>", { review: { title: "A button", changes: [{ part: "", text: "A button" }] } });
  sync();
  expect(flows().proposals).toHaveLength(1);
  expect(isNew("session/v1")).toBe(true);
  expect(designs.preview(at("session/v1").id, before, "session/v1/index.html")).toContain("today");
  expect(at("session/v1").named).toMatchObject([{ title: "A button" }]);
});

test("a page that turns out to be the proposal becomes new, and one that is given up has nothing left to review", () => {
  write("session/v1", "<p>same</p>", context);
  sync();
  describe("session/v1", { review: { title: "This is the change", changes: [] } });
  sync();
  expect([isNew("session/v1"), at("session/v1").named]).toMatchObject([true, [{ title: "This is the change" }]]);
  describe("session/v1", context);
  sync();
  expect([isNew("session/v1"), at("session/v1").named, flows().proposals]).toEqual([false, undefined, []]);
});

test("an approval of the person holds, whatever the agent writes about the page later", () => {
  write("notice/v1", "<p>notice</p>");
  sync();
  approve("notice/v1");
  describe("notice/v1", context);
  sync();
  expect(flows().approved.map(({ title }) => title)).toEqual(["notice/v1"]);
  designs.handle({ type: "design.organize", revisionId: at("notice/v1").id, operation: "remove", target: "" });
  expect(flows()).toMatchObject({ approved: [], proposals: [] });
});

test("one proposal makes a screen a design, and set aside it is context again", () => {
  write("session/v1", "<p>today</p>", context);
  write("idea/v1", "<p>idea</p>", { parent: "session/v1" });
  sync();
  expect(flows().proposals.map(({ current }) => current.title)).toEqual(["idea/v1"]);
  designs.handle({ type: "design.set-aside", revisionId: at("idea/v1").id, isSetAside: true });
  expect(flows().proposals).toEqual([]);
});

test("a branch of a context screen is a proposal", () => {
  write("session/v1", "<p>today</p>", context);
  sync();
  const result = designs.handle({ type: "design.branch", revisionId: "copy", fromId: at("session/v1").id });
  expect(result).toMatchObject({ status: "accepted" });
  expect(flows().proposals).toHaveLength(1);
});

test("a screen without its page keeps its role, words and place, and comes back in place", () => {
  write("notice/v1", "<p>notice</p>", flow(1));
  describe("session/v1", { ...flow(2), ...context, screen: "Implementation", purpose: "Follow the agent." });
  sync(false);
  // The files may still be on their way.
  expect(planned()).toEqual([]);
  sync();
  approve("notice/v1");
  const before = at("notice/v1");
  expect(planned()).toMatchObject([{ id: "session", title: "Implementation", role: "context", purpose: "Follow the agent.", missing: "session/v1", flows: [{ name: "Merge", order: 2, action: "Go on" }] }]);
  expect(all().invalidStudioPaths!["d"]).toEqual(["session/v1"]);
  expect(flows().proposals).toHaveLength(1);

  writeFileSync(file("session/v1", "index.html"), "<p>session</p>");
  sync();
  expect(planned()).toEqual([]);
  expect(flows().screens.map(({ root: page, isContext }) => [page.title, isContext])).toEqual([["notice/v1", false], ["session/v1", true]]);
  expect(at("notice/v1")).toEqual(before);
  expect(flows().approved.map(({ id }) => id)).toEqual([before.id]);
});

test("a missing page stands beside what map.json plans, and a working page keeps its last preview", () => {
  write("cart/v1", "<p>cart</p>", flow(1));
  describe("pay/v1", flow(2));
  writeFileSync(join(workspace, "studio", "map.json"), JSON.stringify({ planned: [{ id: "pay", title: "Planned pay", ...flow(2) }, { id: "done", title: "Done", role: "context", ...flow(3), question: { text: "Which?", options: ["A", "B"] } }] }));
  sync();
  expect(planned().map(({ id, title, missing, role, question }) => [id, title, missing, role, question])).toEqual([["done", "Done", undefined, "context", undefined], ["pay", "pay/v1", "pay/v1", undefined, undefined]]);
  // An unreadable file changes nothing about the plan, and neither loses what is missing.
  writeFileSync(join(workspace, "studio", "map.json"), "{");
  rmSync(file("cart/v1", "index.html"));
  sync();
  expect(planned().map(({ id }) => id)).toEqual(["done", "pay"]);
  expect(designs.find(at("cart/v1").id)!.html).toContain("cart");
  rmSync(join(workspace, "studio", "pay"), { recursive: true });
  rmSync(join(workspace, "studio", "map.json"));
  sync();
  expect(all().maps).toEqual({});
});

test("a broken alternative is no screen of its own", () => {
  write("cart/v1", "<p>cart</p>", flow(1));
  describe("other/v1", { ...flow(1), parent: "cart/v1" });
  sync();
  expect(planned()).toEqual([]);
});
