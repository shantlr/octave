/** What was read, suggested and chosen is JSON: always read and written whole, and never searched. */
export const briefsMigration = `
  -- Requests to an agent for a brief. They are not runs, because they are no part of a discussion or its sessions.
  CREATE TABLE brief_drafts (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    status TEXT NOT NULL CHECK (status IN ('running', 'stopping', 'completed', 'cancelled', 'failed')),
    failure TEXT,
    agent TEXT NOT NULL,
    effective_agent TEXT,
    source TEXT CHECK (source IN ('live', 'replay', 'sample')),
    usage TEXT,
    -- The prices at the time of the request.
    rates TEXT,
    input TEXT NOT NULL,
    base TEXT NOT NULL,
    proposal TEXT,
    dropped_items INTEGER NOT NULL DEFAULT 0,
    choices TEXT NOT NULL DEFAULT '{}',
    started_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX brief_drafts_by_discussion ON brief_drafts (discussion_id);
  CREATE UNIQUE INDEX one_live_draft_per_discussion ON brief_drafts (discussion_id) WHERE status IN ('running', 'stopping');

  -- Approved briefs. The text is stored as it was exported, so a later change of the renderer cannot touch it either.
  CREATE TABLE brief_revisions (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    markdown TEXT NOT NULL,
    evidence TEXT NOT NULL,
    decisions TEXT NOT NULL,
    artifacts TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    UNIQUE (discussion_id, number)
  ) STRICT;
  CREATE TRIGGER brief_revisions_stay BEFORE UPDATE ON brief_revisions BEGIN SELECT RAISE(ABORT, 'An approved brief never changes'); END;
`;

/** The brief as a file that the agent maintains, and comments on it. */
export const livingBriefsMigration = `
  -- What the file had when Octave last read or wrote it. Anything else in it is a change of the agent.
  ALTER TABLE briefs ADD COLUMN file_digest TEXT;

  CREATE TABLE brief_updates (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    run_id TEXT REFERENCES runs (id),
    author TEXT NOT NULL CHECK (author IN ('agent', 'user')),
    before_text TEXT NOT NULL,
    text TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX brief_updates_by_discussion ON brief_updates (discussion_id);

  -- A comment without an entry is about the brief.
  CREATE TABLE passage_comments_next (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    entry_id TEXT REFERENCES entries (id),
    start_offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL,
    quote TEXT NOT NULL,
    place INTEGER NOT NULL,
    places INTEGER NOT NULL,
    text TEXT NOT NULL,
    -- The run that sent it. Empty while it belongs to the draft.
    run_id TEXT REFERENCES runs (id),
    -- Set while the comment is part of a message to a working agent. It leaves the draft then, and can come back.
    steer_id TEXT REFERENCES steers (id)
  ) STRICT;
  INSERT INTO passage_comments_next (id, discussion_id, entry_id, start_offset, end_offset, quote, place, places, text, run_id, steer_id)
    SELECT id, discussion_id, entry_id, start_offset, end_offset, quote, place, places, text, run_id, steer_id FROM passage_comments ORDER BY rowid;
  DROP TABLE passage_comments;
  ALTER TABLE passage_comments_next RENAME TO passage_comments;
  CREATE INDEX unsent_comments ON passage_comments (discussion_id) WHERE run_id IS NULL AND steer_id IS NULL;
`;

/** Changes from before this belong to a single brief, which gets its ID when its discussion is opened, or to a whole plan. */
export const briefUpdatesMigration = `ALTER TABLE brief_updates ADD COLUMN outcome_id TEXT;`;
