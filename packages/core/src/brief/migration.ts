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
