/** Sources are JSON: always read and written whole, and never searched. */
export const ideasMigration = `
  CREATE TABLE ideas (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects (id),
    text TEXT NOT NULL,
    sources TEXT NOT NULL,
    created_at TEXT NOT NULL,
    removed_at TEXT
  ) STRICT;
  CREATE INDEX ideas_by_project ON ideas (project_id);

  -- Discussions that were started from a note. Closing one changes nothing here.
  CREATE TABLE idea_links (
    idea_id TEXT NOT NULL REFERENCES ideas (id),
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    PRIMARY KEY (idea_id, discussion_id)
  ) STRICT;
  CREATE INDEX idea_links_by_discussion ON idea_links (discussion_id);

  CREATE TABLE idea_suggestions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects (id),
    -- What the words are about, without the phrase that puts it off. The same thought is suggested once.
    topic TEXT NOT NULL,
    text TEXT NOT NULL,
    sources TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'dismissed', 'saved')),
    UNIQUE (project_id, topic)
  ) STRICT;

  -- Messages that were already read, so none is suggested from twice.
  CREATE TABLE idea_scans (
    entry_id TEXT PRIMARY KEY REFERENCES entries (id)
  ) STRICT;

  CREATE TABLE idea_settings (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    pane_width INTEGER NOT NULL
  ) STRICT;
`;

/** Which note settled a suggestion, so the suggestion comes back when that note is removed. */
export const settledSuggestionsMigration = `
  ALTER TABLE idea_suggestions ADD COLUMN settled_by TEXT REFERENCES ideas (id);
`;
