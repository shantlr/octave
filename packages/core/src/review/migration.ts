export const reviewMigration = `
  -- Local checkouts of a project. One that left the project stays, so its viewed files are still known when it returns.
  CREATE TABLE project_repositories (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects (id),
    path TEXT NOT NULL,
    position INTEGER NOT NULL,
    removed_at TEXT,
    UNIQUE (project_id, path)
  ) STRICT;

  -- Where each discussion left its review.
  CREATE TABLE reviews (
    discussion_id TEXT PRIMARY KEY REFERENCES discussions (id),
    repository_id TEXT NOT NULL REFERENCES project_repositories (id),
    view TEXT NOT NULL CHECK (view IN ('unified', 'split', 'current')),
    path TEXT
  ) STRICT;

  -- Every version that was viewed, so a file that returns to one of them is viewed again.
  CREATE TABLE viewed_files (
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    repository_id TEXT NOT NULL REFERENCES project_repositories (id),
    path TEXT NOT NULL,
    version TEXT NOT NULL,
    PRIMARY KEY (discussion_id, repository_id, path, version)
  ) STRICT;

  CREATE TABLE code_comments (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    repository_id TEXT NOT NULL REFERENCES project_repositories (id),
    repository_name TEXT NOT NULL,
    path TEXT NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('original', 'current')),
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    excerpt TEXT NOT NULL,
    -- The commit, empty without one, and the Git object ID of the commented content.
    head TEXT,
    version TEXT NOT NULL,
    text TEXT NOT NULL,
    -- 0 while it is being written. Only an added one is part of the draft.
    is_added INTEGER NOT NULL CHECK (is_added IN (0, 1)),
    -- As for passage_comments: the run or the message that took it out of the draft.
    run_id TEXT REFERENCES runs (id),
    steer_id TEXT REFERENCES steers (id)
  ) STRICT;
  CREATE INDEX unsent_code_comments ON code_comments (discussion_id) WHERE run_id IS NULL AND steer_id IS NULL;

  CREATE TABLE review_settings (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    tree_width INTEGER NOT NULL
  ) STRICT;
`;
