import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate, migrations } from "../../src/migrations.ts";
import { Store } from "../../src/store.ts";

let emptyDatabase: Buffer | undefined;

/** Reuse only the migrated schema within this test file. Restarts and older profiles keep their own data. */
export function databasePath(folder: string, name = "octave.db") {
  const path = join(folder, name);
  if (existsSync(path)) return path;
  if (emptyDatabase) {
    writeFileSync(path, emptyDatabase, { flag: "wx" });
  } else {
    // Close the only connection to flush the WAL before taking the copy.
    new Store(path).close();
    emptyDatabase = readFileSync(path);
  }
  return path;
}

/** All upgrade steps before the first one that has this text. Later steps do not move it. */
export function stepsBefore(text: string) {
  const at = migrations.findIndex((sql) => sql.includes(text));
  // As the end of a slice, -1 would silently mean the newest step.
  if (at < 0) throw new Error(`No upgrade step has: ${text}`);
  return migrations.slice(0, at);
}

/** Moves the data of a closed profile into the tables of an older version. What that version did not know is left out. */
export function rebuildWith(steps: readonly string[], path: string) {
  const newer = `${path}.newer`;
  renameSync(path, newer);
  const database = new DatabaseSync(path);
  migrate(database, steps);
  database.exec("PRAGMA foreign_keys = OFF");
  database.prepare("ATTACH ? AS newer").run(newer);
  const tables = database.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(({ name }) => String(name));
  // Items made from evidence came with a later step, and older tables refuse them.
  const evidence = "NOT IN (SELECT item_id FROM newer.memory_lifecycle_items)";
  for (const table of tables) {
    const columns = database.prepare(`PRAGMA main.table_info(${table})`).all().map(({ name }) => `"${String(name)}"`);
    const key = table === "memory_items" ? "id" : table.startsWith("memory_") && columns.includes('"item_id"') ? "item_id" : null;
    // Some steps begin their table with a row.
    database.exec(`DELETE FROM main.${table};
      INSERT INTO main.${table} (${columns.join(", ")}) SELECT ${columns.join(", ")} FROM newer.${table}${key ? ` WHERE ${key} ${evidence}` : ""}`);
  }
  database.close();
}
