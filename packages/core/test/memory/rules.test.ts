import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { agreedRules, firstRules, groupsMigration } from "../../src/memory/capture/groups-migration.ts";
import type { SampleKnowledge } from "../../src/memory/capture/store.ts";
import { Store } from "../../src/store.ts";
import { rebuildWith, stepsBefore } from "../support/database.ts";
import { claim, folder, start } from "./support.ts";

type App = ReturnType<typeof start>;
const rulesOf = (app: App, projectId = "octave") => app.handle({ type: "memory.project", projectId, topic: null, query: "" }).records;
const topicsOf = (app: App) => app.handle({ type: "memory.project", projectId: "octave", topic: null, query: "" }).topics.map(({ name }) => name);
const lasting = { lasting: true, kind: "preference" };
/** One message whose agent makes one item of it. */
const say = (app: App, words: string, more: Record<string, unknown> = {}, discussionId = "sidebar") => app.turn(words, (ref) => [claim(ref, words, more)], { discussionId });

test("what holds for every feature is a rule at once, and goes to every new session", () => {
  const app = start();
  const words = "Never leave leftover crumbs on any tray";
  say(app, words, { ...lasting, topic: "Crumbs" });
  expect(rulesOf(app)).toMatchObject([{ text: words, isAutomatic: true, isMoved: false, from: "Private sidebar talk" }]);
  expect(app.submit("Hello", { discussionId: "redesign" }).run.prompt.match(/leftover crumbs/g)).toHaveLength(1);
  expect(app.submit("Hello", { discussionId: "roses" }).run.prompt).not.toContain("leftover crumbs");
  app.core.close();
});

test("a wish about one feature stays with it, whatever words it uses", () => {
  const app = start();
  // The agent was not sure, or said nothing about it.
  say(app, "The bell should always ring as softly as possible", { kind: "preference", topic: "Bell", lasting: false });
  say(app, "The bell always rings twice", { topic: "Bell" });
  // Said for now, only here, or not settled.
  say(app, "For now we count every tray", { ...lasting, topic: "Counting" });
  say(app, "We weigh every tray in this redesign", { ...lasting, topic: "Weighing", reach: "discussion" });
  say(app, "Perhaps every tray could be washed", { ...lasting, topic: "Washing", status: "tentative" });
  expect(rulesOf(app)).toEqual([]);
  expect(topicsOf(app)).toEqual(["Bell", "Counting", "Weighing"]);
  app.core.close();
});

test("a rule that is said again is updated, and no second one is added", () => {
  const app = start();
  say(app, "Check every recipe twice before baking", { ...lasting, topic: "Recipes" });
  // In other words, and the agent does not notice.
  say(app, "Every recipe is checked twice before we start baking", { ...lasting, topic: "Quality" }, "redesign");
  expect(rulesOf(app).map(({ text }) => text)).toEqual(["Every recipe is checked twice before we start baking"]);
  // The agent notices, and it says something new.
  const { records } = app.handle({ type: "memory.project", projectId: "octave", topic: null, query: "" });
  say(app, "Three checks for each recipe from today on", { ...lasting, topic: "Recipes", corrects: records[0]!.text });
  expect(rulesOf(app).map(({ text }) => text)).toEqual(["Three checks for each recipe from today on"]);
  // The older words stay on record.
  expect(app.handle({ type: "memory.project", projectId: "octave", topic: "Recipes", query: "" }).records).toMatchObject([{ group: "replaced", replacement: "Every recipe is checked twice before we start baking" }]);
  // Something else about recipes is another rule.
  say(app, "Never share a recipe with a customer", { ...lasting, topic: "Recipes" });
  expect(rulesOf(app)).toHaveLength(2);
  app.core.close();
});

test("a rule for all projects stays one when it is said again in one of them", () => {
  const app = start();
  say(app, "I always want short answers with the result first", { ...lasting, reach: "personal", topic: "Answers" }, "roses");
  say(app, "Short answers please, always with the result first", { ...lasting, topic: "Answers" });
  expect(rulesOf(app)).toMatchObject([{ text: "Short answers please, always with the result first", isEverywhere: true }]);
  expect(rulesOf(app, "garden")).toHaveLength(1);
  // Said for this project alone, the other one stays.
  say(app, "In this project, answers are long with the result last", { ...lasting, topic: "Answers", corrects: "Short answers please, always with the result first" });
  expect(rulesOf(app)).toHaveLength(2);
  expect(rulesOf(app, "garden").map(({ text }) => text)).toEqual(["Short answers please, always with the result first"]);
  app.core.close();
});

test("a decision about one feature ends no rule, and only the person gives one up", () => {
  const app = start();
  const rule = "Every screen has a key for each button";
  say(app, rule, { ...lasting, topic: "Keys" });
  say(app, "The bell screen has no keys", { topic: "Bell", corrects: rule });
  expect(rulesOf(app).map(({ text }) => text)).toEqual([rule]);
  expect(topicsOf(app)).toEqual(["Bell"]);
  say(app, "We no longer need a key for each button", { kind: "preference", topic: "Keys", status: "dropped", corrects: rule });
  expect(rulesOf(app)).toEqual([]);
  app.core.close();
});

test("a decision becomes a rule when the person says later that it holds everywhere", () => {
  const app = start();
  const words = "Trays are washed before noon";
  say(app, words, { topic: "Trays" });
  expect(rulesOf(app)).toEqual([]);
  say(app, words, { ...lasting, kind: "decision", topic: "Trays" });
  expect(rulesOf(app).map(({ text }) => text)).toEqual([words]);
  // What the person has sorted by hand is not sorted again.
  const other = "Racks are dried in the sun";
  say(app, other, { topic: "Racks" });
  const [record] = app.handle({ type: "memory.project", projectId: "octave", topic: "Racks", query: "" }).records;
  app.handle({ type: "memory.project-edit", projectId: "octave", ref: { id: record!.id, revision: record!.revision }, edit: { action: "move", to: "work" } });
  say(app, other, { ...lasting, kind: "decision", topic: "Racks" });
  expect(rulesOf(app)).toHaveLength(1);
  app.core.close();
});

test("an agent opens a title and gets every decision behind it, with its words", () => {
  const app = start();
  for (let index = 0; index < 9; index++) say(app, `Oven number ${index} has a window`, { topic: "Oven" });
  const live = app.submit("Put it in the oven", { discussionId: "redesign" });
  const title = JSON.parse(live.run.prompt.split("\n").find((line) => line.startsWith('{"title"'))!);
  expect(title).toEqual({ title: "Private sidebar talk", records: 9, session: "sidebar" });
  const tool = live.run.historyTools!.find(({ name }) => name === "search_knowledge")!;
  const open = (more = {}) => JSON.parse(tool.call({ topic: "Oven", session: title.session, status: "active", ...more }).text).result.matches;
  expect(open()).toHaveLength(9);
  expect(open()[0]).toMatchObject({ text: "Oven number 8 has a window", excerpt: "Oven number 8 has a window", href: "#session-sidebar" });
  expect(open({ session: "redesign" })).toEqual([]);
  expect(open({ session: "roses" })).toEqual([]);
  app.core.close();
});

const inOctave = { kind: "project", projectId: "octave" } as const;
const old = (id: string, text: string, more: Partial<SampleKnowledge> = {}): SampleKnowledge => ({ id, scope: inOctave, topic: "Older", kind: "preference", state: "active", text, source: { discussionId: "talk", excerpt: `Said: ${text}`, entryId: null }, ...more });

/** A profile of the version before, with these records. */
function upgraded(records: SampleKnowledge[]) {
  const path = join(folder, "older.db");
  const store = new Store(path);
  for (const id of ["octave", "garden"]) store.addProject({ id, name: id, color: "#000", agentOverride: null });
  store.addDiscussion({ id: "talk", title: "Talk", isTitleProvisional: false, homeProjectId: "octave", linkedProjectIds: [], closedAt: null, agent: null });
  for (const record of records) store.memory.addSample(record);
  store.close();
  rebuildWith(stepsBefore(groupsMigration), path);
  const before = new DatabaseSync(path);
  const kept = ["memory_items", "memory_revisions", "memory_sources"].map((table) => [table, before.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()] as const);
  before.close();
  new Store(path).close();
  const after = new DatabaseSync(path);
  // Nothing on record is deleted or put in other words.
  for (const [table, rows] of kept) expect(after.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).toEqual(expect.arrayContaining(rows.map((row) => expect.objectContaining(row))));
  expect(after.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  after.close();
  return new Store(path);
}
const rulesIn = (store: Store, projectId = "octave") => store.memory.project(projectId).filter(({ state, isLasting }) => state === "active" && isLasting).map(({ text }) => text);

test("the first rules are in place once after the update, and take the place of what said the same", () => {
  const from = firstRules.flatMap((rule) => (rule.from === undefined ? [] : [old(rule.from, `Older words for ${rule.topic}`)]));
  const store = upgraded([old(agreedRules, "These are our rules"), ...from, old("other", "Something else")]);
  const rules = rulesIn(store);
  expect(rules).toHaveLength(6);
  expect(new Set(rules).size).toBe(6);
  expect(rules).toEqual(expect.arrayContaining(firstRules.map(({ text }) => text)));
  // The one about commands holds in all projects.
  expect(rulesIn(store, "garden")).toEqual(["Say which directory each terminal command runs from."]);
  const all = store.memory.project("octave");
  expect(all.filter(({ state }) => state === "superseded").map(({ id }) => id).toSorted()).toEqual(from.map(({ id }) => id).toSorted());
  expect(store.memory.source("talk", { id: "first-rule-3", revision: 1 })?.excerpt).toBe("Said: Older words for Keyboard shortcuts");
  expect(all.find(({ id }) => id === "other")).toMatchObject({ state: "active", revision: 1 });
  store.close();
});

test("a rule that the person has for all projects already is not added again, and other profiles get none", () => {
  const known = upgraded([old(agreedRules, "These are our rules"), old("mine", "Name the folder of every command", { scope: { kind: "personal" } })]);
  expect(rulesIn(known)).toHaveLength(5);
  expect(known.memory.project("garden").map(({ id }) => id)).toEqual(["mine"]);
  known.close();
});

test("a profile without the agreement gets no rules", () => {
  const store = upgraded([old("other", "Something else")]);
  expect(store.memory.project("octave").map(({ id }) => id)).toEqual(["other"]);
  store.close();
});
