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

export const squashMigration = `
  -- Until now, each merge kept all commits. That stays so for every repository that is known already, also for one that left its project.
  ALTER TABLE repository_delivery ADD COLUMN method TEXT NOT NULL DEFAULT 'merge' CHECK (method IN ('squash', 'merge'));
  INSERT INTO repository_delivery (repository_id, removes_checkout, method)
    SELECT id, 1, 'merge' FROM project_repositories WHERE id NOT IN (SELECT repository_id FROM repository_delivery);

  -- A CHECK cannot be changed in place, so the table is replaced. \`kind\` can be a squash now.
  CREATE TABLE new_completions (
    id TEXT PRIMARY KEY,
    implementation_id TEXT NOT NULL REFERENCES implementations (id),
    kind TEXT NOT NULL CHECK (kind IN ('fast-forward', 'merge', 'squash')),
    source_ref TEXT NOT NULL,
    source TEXT NOT NULL,
    target_ref TEXT NOT NULL,
    target TEXT NOT NULL,
    result TEXT NOT NULL,
    tree TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('merging', 'merged', 'uncertain', 'not-merged')),
    issue TEXT,
    merged_at TEXT,
    cleanup TEXT NOT NULL CHECK (cleanup IN ('none', 'pending', 'removed', 'kept')),
    cleanup_issue TEXT,
    ignored_version TEXT
  ) STRICT;
  INSERT INTO new_completions
    SELECT id, implementation_id, kind, source_ref, source, target_ref, target, result, tree, created_at, status, issue, merged_at, cleanup, cleanup_issue, ignored_version
    FROM implementation_completions ORDER BY rowid;
  DROP TABLE implementation_completions;
  ALTER TABLE new_completions RENAME TO implementation_completions;
  CREATE UNIQUE INDEX one_completion ON implementation_completions (implementation_id) WHERE status <> 'not-merged';
  CREATE TRIGGER completion_intent_stays
    BEFORE UPDATE OF id, implementation_id, kind, source_ref, source, target_ref, target, result, tree, created_at ON implementation_completions
    BEGIN SELECT RAISE(ABORT, 'What was approved never changes'); END;

  -- The latest message that an agent wrote for a squash.
  CREATE TABLE squash_messages (
    implementation_id TEXT PRIMARY KEY REFERENCES implementations (id),
    message TEXT NOT NULL,
    -- The turn that wrote it. Empty for one that was asked for beside the review.
    run_id TEXT REFERENCES runs (id),
    -- Names the changes that it describes. Empty until its turn is over.
    changes TEXT
  ) STRICT;

  -- What it took to write one beside the review. The tokens of a turn are a part of its reply.
  CREATE TABLE squash_message_requests (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    agent TEXT NOT NULL,
    source TEXT,
    usage TEXT,
    rates TEXT
  ) STRICT;
`;
