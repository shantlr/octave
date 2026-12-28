export const turnsMigration = `
  -- What each run of an implementation did to its files. Git keeps both sides as trees, and the refs below \`ref\` hold on to them.
  CREATE TABLE implementation_turns (
    run_id TEXT PRIMARY KEY REFERENCES runs (id),
    implementation_id TEXT NOT NULL REFERENCES implementations (id),
    ref TEXT NOT NULL UNIQUE,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    -- A released one only waits for its refs to be deleted.
    state TEXT NOT NULL CHECK (state IN ('working', 'finished', 'unavailable', 'released')),
    start_tree TEXT,
    end_tree TEXT,
    files INTEGER NOT NULL DEFAULT 0,
    added INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX turns_of_implementation ON implementation_turns (implementation_id);

  -- As viewed_files, but only within one turn.
  CREATE TABLE viewed_turn_files (
    run_id TEXT NOT NULL REFERENCES implementation_turns (run_id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    version TEXT NOT NULL,
    PRIMARY KEY (run_id, path, version)
  ) STRICT;
`;
