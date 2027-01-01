import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { MemoryFrame } from "../../src/memory/contract.ts";
import { migrations } from "../../src/migrations.ts";
import { Store } from "../../src/store.ts";
import { claim, folder, refsIn, start } from "./support.ts";

/** Without where it was said. Only the core sorts by that, and names it nowhere. */
const stated = ({ candidates, ...frame }: MemoryFrame) => ({ ...frame, candidates: candidates.map(({ origin: _origin, ...item }) => item) });
const path = () => join(folder, "octave.db");

test("a preference reaches every project without its private example, and one that names work does not leave", () => {
  const app = start();
  const words = "I always send with Cmd+Enter, like in the Octave composer";
  app.turn(words, (ref) => [claim(ref, words, { kind: "preference", reach: "personal", topic: "Octave composer", statement: "Cmd+Enter sends a message" })]);
  const [item] = app.items("roses");
  expect(item).toMatchObject({ scope: { kind: "personal" }, text: "Cmd+Enter sends a message", topic: "General" });
  expect(JSON.stringify(stated(app.core.knowledge.read("roses", null)))).not.toMatch(/octave|sidebar|composer/i);
  expect(app.core.knowledge.source("roses", item!)).toBeNull();
  expect(app.core.knowledge.source("redesign", item!)).toMatchObject({ excerpt: words });

  const rule = "I want tabs in Octave";
  app.turn(rule, (ref) => [claim(ref, rule, { kind: "preference", reach: "personal" })]);
  expect(app.items("roses")).toHaveLength(1);
  expect(app.items("redesign")).toHaveLength(2);
  app.core.close();
});

test("OES shares one decision with Reginald, and nothing around it", () => {
  const app = start();
  const words = "For OES and Reginald, dates are always sent as ISO strings";
  const say = (ref: string, more = {}) => claim(ref, words, { topic: "Rail pricing secret", statement: "Dates are always sent as ISO strings", sharedWith: ["Reginald"], ...more });
  app.turn(words, (ref) => [say(ref)], { discussionId: "rail" });
  const frame = app.core.knowledge.read("api", null, "dates");
  expect(frame.candidates).toMatchObject([{ scope: { kind: "shared", projectIds: ["oes", "reginald"] }, topic: "General", text: "Dates are always sent as ISO strings" }]);
  expect(JSON.stringify(stated(frame))).not.toMatch(/rail|secret|For OES/i);
  expect(app.core.knowledge.source("api", frame.candidates[0]!)).toBeNull();
  expect(app.items("roses", "dates")).toEqual([]);
  // Whoever only borrows it cannot change it for the others, but can leave it out.
  expect(app.edit(frame.candidates[0]!, { action: "correct", text: "Dates are numbers" }, "api")).toBe("denied");
  expect(app.edit(frame.candidates[0]!, { action: "exclude" }, "api")).toBe("saved");
  expect(app.core.knowledge.read("api", null).excludedIds).toHaveLength(1);
  expect(app.core.knowledge.read("rail", null).excludedIds).toEqual([]);
  app.core.close();
});

test("an agent cannot share what the person did not say, or with a project that they did not name", () => {
  const app = start();
  const words = "For OES and Reginald, dates are ISO strings";
  app.turn(words, (ref) => [claim(ref, words, { statement: "Dates are ISO strings, because the Garden budget is low", sharedWith: ["Reginald"] })], { discussionId: "rail" });
  const plain = "Prices are whole cents";
  app.turn(plain, (ref) => [claim(ref, plain, { sharedWith: ["Reginald"], topic: "Prices" })], { discussionId: "rail" });
  expect(app.items("api")).toEqual([]);
  expect(app.items("rail").map(({ scope }) => scope.kind)).toEqual(["project", "project"]);
  app.core.close();
});

test("a linked project reads and gives nothing", () => {
  const app = start();
  const words = "Roses need water every day";
  app.turn(words, (ref) => [claim(ref, words)], { discussionId: "roses" });
  app.handle({ type: "discussion.link", discussionId: "sidebar", projectIds: ["garden"] });
  expect(app.items("sidebar", "roses water")).toEqual([]);
  const [item] = app.items("roses");
  expect(app.core.knowledge.source("sidebar", item!)).toBeNull();
  expect(app.edit(item!, { action: "withdraw" })).toBe("denied");
  app.core.close();
});

test("an exception for one discussion leaves the rule of the project", () => {
  const app = start();
  const rule = "Buttons are blue";
  app.turn(rule, (ref) => [claim(ref, rule, { topic: "Buttons" })]);
  const exception = "Only in this redesign, buttons are green";
  app.turn(exception, (ref) => [claim(ref, exception, { topic: "Buttons", corrects: rule, reach: "discussion" })], { discussionId: "redesign" });
  expect(app.states("redesign")).toEqual([`active: ${rule}`, `active: ${exception}`]);
  expect(app.states("sidebar")).toEqual([`active: ${rule}`]);
  app.core.close();
});

test("search finds a corrected statement by its new words only, also after the index is made again", () => {
  const app = start();
  const words = "History is a prominent entry of the sidebar";
  app.turn(words, (ref) => [claim(ref, words, { kind: "observation", topic: "History" })]);
  app.edit(app.items()[0]!, { action: "correct", text: "History is a quiet footer link" });
  const check = (current: typeof app) => {
    expect(current.states("redesign", 'footer" OR * NEAR(')).toEqual(["active: History is a quiet footer link"]);
    expect(current.states("roses", "history footer prominent")).toEqual([]);
  };
  check(app);
  app.core.close();

  const database = new DatabaseSync(path());
  const { text } = database.prepare("SELECT group_concat(statement || topic) AS text FROM memory_index").get() as { text: string };
  expect(text).toBe("History is a quiet footer linkHistory");
  database.exec("DELETE FROM memory_index");
  database.close();
  const again = start();
  check(again);
  again.core.close();

  // Even without any index, what is in force is still there.
  const broken = new DatabaseSync(path());
  broken.exec("DROP TABLE memory_index; CREATE VIEW memory_index AS SELECT 1 AS item_id");
  broken.close();
  const last = start();
  expect(last.states("redesign", "nothing like it")).toEqual(["active: History is a quiet footer link"]);
  last.core.close();
});

test("edits: a stale view is refused, and each undo goes back one step", () => {
  const app = start();
  const words = "Buttons are blue";
  app.turn(words, (ref) => [claim(ref, words)]);
  const [first] = app.items();
  const { version } = app.core.knowledge.read("sidebar", null, "anything");
  expect(app.edit(first!, { action: "correct", text: "Buttons are green" })).toBe("saved");
  expect(app.core.knowledge.edit("sidebar", version, first!, { action: "withdraw" })).toBe("stale");
  const [green] = app.items();
  expect(green).toMatchObject({ id: first!.id, revision: 2 });
  expect(app.edit(green!, { action: "undo" })).toBe("saved");
  const [blue] = app.items();
  expect(blue).toMatchObject({ text: words, revision: 3 });
  expect(app.edit(blue!, { action: "undo" })).toBe("denied");
  // Old revisions keep their own source, so a past turn can still be explained.
  expect(app.core.knowledge.source("sidebar", first!)).toMatchObject({ excerpt: words });
  expect(app.core.knowledge.source("sidebar", green!)).toEqual({ excerpt: "Buttons are green", entryId: null });
  expect(app.edit(blue!, { action: "withdraw" })).toBe("saved");
  // Its own discussion still hears that it was taken back.
  expect(app.items()).toMatchObject([{ state: "withdrawn" }]);
  expect(app.items("redesign")).toEqual([]);
  app.core.close();
});

test("a manifest counts as delivered only when the agent shows that it read the prompt", () => {
  const app = start();
  const words = "Buttons are blue";
  app.turn(words, (ref) => [claim(ref, words)]);
  app.core.close();

  const store = new Store(path());
  const run = store.findRunBySubmission("s1-sidebar")!;
  // As before anything was sent.
  store.memory.sql.run("DELETE FROM memory_manifests");
  const frame = store.memory.read("sidebar", null);
  const [ref] = frame.candidates;
  const stage = (runId: string, sessionId: string, expectedVersion = frame.version) => store.memory.stage({ discussionId: "sidebar", sessionId, runId, expectedVersion, selected: [ref!], injected: [ref!], characters: 20 });
  expect(stage(run.id, "session", "old")).toBe("stale");
  expect(stage(run.id, "session")).toBe("staged");
  expect(store.memory.read("sidebar", "session").sent).toEqual([]);
  store.memory.setDelivered(run.id);
  expect(store.memory.read("sidebar", "session").sent).toEqual([{ id: ref!.id, revision: 1 }]);
  expect(store.memory.read("sidebar", "another").sent).toEqual([]);
  // Asking for it does not change what an edit has to match.
  expect(store.memory.read("sidebar", "session", "blue").version).toBe(frame.version);
  expect(stage(run.id, "session")).toBe("stale");
  expect(store.memory.manifest("sidebar", run.id)).toEqual({ selected: [{ id: ref!.id, revision: 1 }], injected: [{ id: ref!.id, revision: 1 }], characters: 20 });
  expect(store.memory.manifest("roses", run.id)).toBeNull();

  // Withdrawn later, it still has to be told to the session that knows it.
  store.memory.edit("sidebar", frame.version, ref!, { action: "withdraw" });
  expect(store.memory.read("sidebar", "session").candidates).toMatchObject([{ id: ref!.id, state: "withdrawn" }]);
  store.close();
});

test.each([
  ["a first word", (tell: (type: "text" | "failed") => void) => tell("text"), 1],
  ["a failed start", (tell: (type: "text" | "failed") => void) => tell("failed"), 0],
])("delivery in a run that ends with %s", (_, end, delivered) => {
  const app = start({ memory: { defaults: { isCapturing: false } } });
  app.handle({ type: "decision.save", decision: { id: "manual", discussionId: "sidebar", sourceEntryId: null, text: "Buttons are blue", rationale: "", status: "active" } });
  const connection = app.submit("Hello");
  const frame = app.core.knowledge.read("sidebar", null);
  const ref = { id: frame.candidates[0]!.id, revision: 1 };
  const sessionId = connection.run.session.id;
  app.core.knowledge.stage({ discussionId: "sidebar", sessionId, runId: connection.run.runId, expectedVersion: frame.version, selected: [ref], injected: [ref], characters: 5 });
  expect(app.core.knowledge.read("sidebar", sessionId).sent).toEqual([]);
  end((type) => connection.tell(type === "text" ? { type, text: "Hi" } : { type, code: "start-timeout" }));
  expect(app.core.knowledge.read("sidebar", sessionId).sent).toHaveLength(delivered);
  app.core.close();
});

test("an older profile keeps its decisions, and nothing else becomes knowledge", () => {
  const before = migrations.slice(0, migrations.findIndex((step) => step.includes("memory_clock")));
  const old = new DatabaseSync(path());
  old.exec("PRAGMA foreign_keys = OFF");
  for (const step of before) old.exec(step);
  old.exec(`
    PRAGMA user_version = ${before.length};
    INSERT INTO projects (id, name, color, position) VALUES ('octave', 'Octave', '#000', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('sidebar', 'Old', 'octave', 0);
    INSERT INTO decisions (id, discussion_id, source_entry_id, text, rationale, status) VALUES ('one', 'sidebar', NULL, 'Stable order', '', 'active'), ('two', 'sidebar', NULL, 'Red icons', '', 'withdrawn');
  `);
  old.close();
  const app = start();
  expect(app.items()).toMatchObject([{ text: "Stable order", decisionId: "one", state: "active" }]);
  expect(app.items("sidebar", "stable")).toHaveLength(1);
  // The count of positions goes on after the old ones.
  const words = "Red icons again";
  app.turn(words, (ref) => [claim(ref, words)]);
  expect(app.outcomes()).toEqual(["saved"]);
  app.core.close();
});

test("diagnostics and events carry no words", () => {
  const app = start();
  const connection = app.submit("The secret garden rule");
  connection.report(claim(refsIn(connection.run.prompt)[0]!, "The secret garden rule"), { nonsense: "secret" });
  connection.say("ok");
  connection.complete();
  app.edit(app.items()[0]!, { action: "exclude" });
  expect(JSON.stringify(app.records)).not.toMatch(/secret/);
  // What was saved, that the message waits because of the other item, and the exclusion.
  expect(app.events.filter(({ type }) => type === "memory.changed").map(({ sequence: _, ...event }) => event)).toEqual(Array(3).fill({ type: "memory.changed" }));
  app.core.close();
});

test("only the project that shared a statement can end it, and only for everyone it holds for", () => {
  const app = start();
  const share = "For OES, Reginald and Octave, dates are ISO strings";
  app.turn(share, (ref) => [claim(ref, share, { topic: "Dates", statement: "Dates are ISO strings", sharedWith: ["Reginald", "Octave"] })], { discussionId: "rail" });
  const borrowed = "For Reginald, OES and Garden, dates are plain numbers";
  app.turn(borrowed, (ref) => [claim(ref, borrowed, { topic: "Dates", statement: "Dates are plain numbers", sharedWith: ["OES", "Garden"], corrects: "Dates are ISO strings" })], { discussionId: "api" });
  const narrow = "For OES and Reginald, dates are long texts";
  app.turn(narrow, (ref) => [claim(ref, narrow, { topic: "Dates", statement: "Dates are long texts", sharedWith: ["Reginald"], corrects: "Dates are ISO strings" })], { discussionId: "rail" });
  expect(app.states("sidebar", "dates")).toEqual(["active: Dates are ISO strings"]);
  const all = "For OES, Reginald and Octave, dates are whole seconds";
  app.turn(all, (ref) => [claim(ref, all, { topic: "Dates", statement: "Dates are whole seconds", sharedWith: ["Reginald", "Octave"], corrects: "Dates are ISO strings" })], { discussionId: "rail" });
  expect(app.states("sidebar", "dates")).toEqual(["active: Dates are whole seconds", "superseded: Dates are ISO strings"]);
  app.core.close();
});

test("a short topic, a not and a number do not leave the project unless the person said them", () => {
  const app = start();
  const taste = "I prefer short answers";
  app.turn(taste, (ref) => [claim(ref, taste, { kind: "preference", reach: "personal", topic: "SSO" })]);
  expect(app.items("roses")).toMatchObject([{ topic: "General", text: taste }]);
  for (const [index, statement] of ["Logs are not kept", "Logs are kept 30 days", "The logs are kept"].entries()) {
    const words = `For OES and Reginald, the logs are kept for days, version ${"abc"[index]}`;
    app.turn(words, (ref) => [claim(ref, words, { topic: "Logs", statement, sharedWith: ["Reginald"] })], { discussionId: "rail" });
  }
  expect(app.items("api", "logs").filter(({ scope }) => scope.kind === "shared")).toMatchObject([{ text: "The logs are kept" }]);
  app.core.close();
});
