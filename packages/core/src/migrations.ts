import type { DatabaseSync } from "node:sqlite";
import { StartupError } from "./errors.ts";

/** Append only. The position in this list is the schema version. */
export const migrations: readonly string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    position INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE discussions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    home_project_id TEXT NOT NULL REFERENCES projects (id),
    position INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE discussion_links (
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    project_id TEXT NOT NULL REFERENCES projects (id),
    PRIMARY KEY (discussion_id, project_id)
  ) STRICT;

  CREATE TABLE drafts (
    discussion_id TEXT PRIMARY KEY REFERENCES discussions (id),
    text TEXT NOT NULL
  ) STRICT;

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    submission_id TEXT NOT NULL UNIQUE,
    connection_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('streaming', 'waiting', 'completed', 'interrupted')),
    last_sequence INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE UNIQUE INDEX one_live_run_per_discussion ON runs (discussion_id) WHERE status IN ('streaming', 'waiting');

  CREATE TABLE entries (
    position INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    run_id TEXT NOT NULL REFERENCES runs (id),
    role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
    text TEXT NOT NULL
  ) STRICT;

  CREATE INDEX entries_by_discussion ON entries (discussion_id, position);

  CREATE TABLE permission_requests (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs (id),
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'allowed', 'denied', 'expired'))
  ) STRICT;
  `,
  `
  CREATE TABLE window_settings (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    sidebar_width INTEGER NOT NULL
  ) STRICT;
  `,
];

export function transaction<Result>(database: DatabaseSync, work: () => Result): Result {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function migrate(database: DatabaseSync, list: readonly string[] = migrations) {
  const { user_version: current } = database.prepare("PRAGMA user_version").get() as { user_version: number };
  if (current > list.length) throw new StartupError("database-newer-than-app");

  list.slice(current).forEach((sql, index) => {
    try {
      transaction(database, () => {
        database.exec(sql);
        database.exec(`PRAGMA user_version = ${current + index + 1}`);
      });
    } catch (error) {
      throw new StartupError("migration-failed", error);
    }
  });
}
