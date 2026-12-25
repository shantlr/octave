import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { StartupError } from "../src/errors.ts";
import { migrations } from "../src/migrations.ts";
import { Store } from "../src/store.ts";

let folder: string;
let path: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-store-"));
  path = join(folder, "octave.db");
});
afterEach(() => rmSync(folder, { recursive: true }));

const project = { id: "p", name: "Project", color: "#000" };
const discussion = { id: "d", title: "Discussion", homeProjectId: "p", linkedProjectIds: [] };

function createStore() {
  const store = new Store(path);
  store.addProject(project, 0);
  store.addDiscussion(discussion, 0);
  store.saveDraft("d", "kept");
  return store;
}

function codeOf(work: () => unknown) {
  try {
    work();
  } catch (error) {
    if (error instanceof StartupError) return error.code;
    throw error;
  }
  return undefined;
}

test("a new database reopens with its data", () => {
  createStore().close();
  const store = new Store(path);
  expect(store.snapshot()).toMatchObject({ projects: [project], discussions: [discussion], drafts: { d: "kept" } });
  store.close();
});

test("a failed migration changes nothing, and the previous version still opens", () => {
  createStore().close();
  const failing = [...migrations, "CREATE TABLE half_done (id TEXT); DELETE FROM drafts; INSERT INTO missing_table VALUES (1)"];
  expect(codeOf(() => new Store(path, failing))).toBe("migration-failed");

  const database = new DatabaseSync(path);
  expect(database.prepare("PRAGMA user_version").get()).toEqual({ user_version: migrations.length });
  expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'half_done'").get()).toBeUndefined();
  database.close();

  const store = new Store(path);
  expect(store.snapshot().drafts).toEqual({ d: "kept" });
  store.close();
});

test("a profile from the first version upgrades and keeps its data", () => {
  const database = new DatabaseSync(path);
  database.exec(`${migrations[0]}; PRAGMA user_version = 1; INSERT INTO projects VALUES ('p', 'Project', '#000', 0)`);
  database.close();
  const store = new Store(path);
  store.saveSidebarWidth(300);
  expect(store.snapshot()).toMatchObject({ projects: [project], sidebarWidth: 300 });
  store.close();
});

test("only migrations that are new to a database run", () => {
  createStore().close();
  const next = [...migrations, "ALTER TABLE discussions ADD COLUMN note TEXT"];
  new Store(path, next).close();
  new Store(path, next).close();
  expect(codeOf(() => new Store(path))).toBe("database-newer-than-app");
});

test("a second writer is refused until the first one closes", () => {
  const first = createStore();
  expect(codeOf(() => new Store(path))).toBe("database-in-use");
  first.close();
  new Store(path).close();
});
