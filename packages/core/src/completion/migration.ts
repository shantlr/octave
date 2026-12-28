// `ignored_version` is no longer used. Older profiles still have it.
export const completionMigration = `
  -- What a person decided once about a repository. No row means that nothing was decided.
  CREATE TABLE repository_delivery (
    repository_id TEXT PRIMARY KEY REFERENCES project_repositories (id),
    mode TEXT CHECK (mode IN ('local', 'manual')),
    target_ref TEXT,
    removes_checkout INTEGER NOT NULL CHECK (removes_checkout IN (0, 1))
  ) STRICT;

  -- Empty for those from before. A later change of the settings does not reach an implementation.
  ALTER TABLE implementations ADD COLUMN target_ref TEXT;

  -- A merge is written down whole before Git changes anything, so Octave can find out later what became of it.
  CREATE TABLE implementation_completions (
    -- Made by the window for each click, so a repeated one finds the first.
    id TEXT PRIMARY KEY,
    implementation_id TEXT NOT NULL REFERENCES implementations (id),
    kind TEXT NOT NULL CHECK (kind IN ('fast-forward', 'merge')),
    source_ref TEXT NOT NULL,
    source TEXT NOT NULL,
    target_ref TEXT NOT NULL,
    target TEXT NOT NULL,
    -- The commit that the destination gets, and its files. It exists before the destination knows it.
    result TEXT NOT NULL,
    tree TEXT NOT NULL,
    created_at TEXT NOT NULL,
    -- From here on it is progress.
    status TEXT NOT NULL CHECK (status IN ('merging', 'merged', 'uncertain', 'not-merged')),
    issue TEXT,
    merged_at TEXT,
    cleanup TEXT NOT NULL CHECK (cleanup IN ('none', 'pending', 'removed', 'kept')),
    cleanup_issue TEXT,
    -- The ignored files whose loss the person agreed to.
    ignored_version TEXT
  ) STRICT;
  -- One at a time, and never a second one after a merge.
  CREATE UNIQUE INDEX one_completion ON implementation_completions (implementation_id) WHERE status <> 'not-merged';
  CREATE TRIGGER completion_intent_stays
    BEFORE UPDATE OF id, implementation_id, kind, source_ref, source, target_ref, target, result, tree, created_at ON implementation_completions
    BEGIN SELECT RAISE(ABORT, 'What was approved never changes'); END;
`;
