/** Revisions and approvals are only ever added, so an ID keeps its meaning. */
export const designsMigration = `
  CREATE TABLE design_directions (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    position INTEGER NOT NULL,
    UNIQUE (discussion_id, position)
  ) STRICT;

  CREATE TABLE design_revisions (
    id TEXT PRIMARY KEY,
    direction_id TEXT NOT NULL REFERENCES design_directions (id),
    number INTEGER NOT NULL,
    parent_id TEXT REFERENCES design_revisions (id),
    title TEXT NOT NULL,
    html TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('reply', 'paste', 'branch')),
    source_entry_id TEXT REFERENCES entries (id),
    source_block INTEGER,
    created_at TEXT NOT NULL,
    UNIQUE (direction_id, number),
    CHECK ((source_kind = 'reply') = (source_entry_id IS NOT NULL AND source_block IS NOT NULL))
  ) STRICT;
  -- A block of a reply is opened once. After that, it leads to its revision.
  CREATE UNIQUE INDEX design_revisions_by_block ON design_revisions (source_entry_id, source_block) WHERE source_entry_id IS NOT NULL;

  CREATE TABLE design_approvals (
    id TEXT PRIMARY KEY,
    revision_id TEXT NOT NULL REFERENCES design_revisions (id),
    -- Where it stands in the discussion. Empty before the first message.
    after_run_id TEXT REFERENCES runs (id),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE design_settings (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    pane_width INTEGER NOT NULL
  ) STRICT;
`;

/** Which mockups are out of consideration, and the last choice of the person about that as JSON. */
export const setAsideMigration = `
  ALTER TABLE design_revisions ADD COLUMN is_set_aside INTEGER NOT NULL DEFAULT 0;
  -- Empty when nobody chose, or when an agent did after that.
  ALTER TABLE design_revisions ADD COLUMN person_choice TEXT;
`;

/** The map of a discussion, and the pages as the person last saw them. */
export const studioMapMigration = `
  -- JSON. What design.json says beyond the title and the flows, and what agents told since the last review.
  ALTER TABLE design_revisions ADD COLUMN about TEXT;
  ALTER TABLE design_revisions ADD COLUMN named TEXT;

  CREATE TABLE studio_maps (
    discussion_id TEXT PRIMARY KEY REFERENCES discussions (id),
    map TEXT NOT NULL
  ) STRICT;

  -- Without a reference to the revision: an earlier page can leave the workspace while a later one is still compared with it.
  CREATE TABLE design_reviews (
    revision_id TEXT PRIMARY KEY,
    direction_id TEXT NOT NULL REFERENCES design_directions (id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    digest TEXT,
    title TEXT NOT NULL,
    -- Empty while the revision still has this page.
    html TEXT
  ) STRICT;
  CREATE INDEX design_reviews_by_direction ON design_reviews (direction_id);
  -- Whatever was there before nobody has to go through.
  INSERT INTO design_reviews (revision_id, direction_id, number, digest, title) SELECT id, direction_id, number, studio_digest, title FROM design_revisions;

  CREATE TABLE answered_questions (
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    question TEXT NOT NULL,
    PRIMARY KEY (discussion_id, question)
  ) STRICT;
`;

/** Screens that the person named for phone previews, for all projects. */
export const phoneSizesMigration = `
  CREATE TABLE phone_sizes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL
  ) STRICT;
`;

/** How large the person made the questions of a review: the width beside the map, and the height beneath it. */
export const questionPaneMigration = `
  CREATE TABLE question_pane_sizes (
    side TEXT PRIMARY KEY CHECK (side IN ('width', 'height')),
    size INTEGER NOT NULL
  ) STRICT;
`;
