import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
