/** What was approved and what became of it. Events are only ever added, and the items that agents hear are made from them. */
export const lifecycleMigration = `
  CREATE TABLE memory_lifecycle_events (
    id INTEGER PRIMARY KEY,
    revision_id TEXT REFERENCES brief_revisions (id),
    implementation_id TEXT REFERENCES implementations (id),
    -- The same thing is only written down once.
    key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('approved', 'launched', 'started', 'commented', 'viewed', 'dropped', 'resumed', 'ahead', 'level', 'merged', 'lost', 'reverted', 'partly-reverted', 'restored')),
    -- Who knows it. No agent is in this list.
    witness TEXT NOT NULL CHECK (witness IN ('person', 'octave', 'git')),
    -- Commits, refs and counts, as JSON.
    detail TEXT NOT NULL,
    -- ISO time. For Git, when Octave saw it.
    at TEXT NOT NULL,
    CHECK ((revision_id IS NULL) <> (implementation_id IS NULL)),
    CHECK ((kind = 'approved') = (revision_id IS NOT NULL)),
    CHECK ((witness = 'git') = (kind IN ('ahead', 'level', 'merged', 'lost', 'reverted', 'partly-reverted', 'restored')))
  ) STRICT;
  CREATE INDEX memory_lifecycle_by_implementation ON memory_lifecycle_events (implementation_id);
  CREATE TRIGGER memory_lifecycle_events_stay BEFORE UPDATE ON memory_lifecycle_events BEGIN SELECT RAISE(ABORT, 'Evidence never changes'); END;
  CREATE TRIGGER memory_lifecycle_events_remain BEFORE DELETE ON memory_lifecycle_events BEGIN SELECT RAISE(ABORT, 'Evidence is never deleted'); END;

  -- Which item speaks about what. What was agreed and what is implemented are never the same item.
  CREATE TABLE memory_lifecycle_items (
    item_id TEXT PRIMARY KEY REFERENCES memory_items (id),
    revision_id TEXT UNIQUE REFERENCES brief_revisions (id),
    implementation_id TEXT UNIQUE REFERENCES implementations (id),
    CHECK ((revision_id IS NULL) <> (implementation_id IS NULL))
  ) STRICT;

  -- The same table with one more cause: 'observed' comes from the events above.
  DROP VIEW memory_current;
  CREATE TABLE memory_revisions_next (
    item_id TEXT NOT NULL REFERENCES memory_items (id),
    revision INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'tentative', 'deferred', 'abandoned', 'superseded', 'withdrawn')),
    text TEXT NOT NULL,
    source_id TEXT NOT NULL REFERENCES memory_sources (id),
    -- 'captured' and 'superseded' come from a report, and 'observed' from evidence. The person did everything else.
    cause TEXT NOT NULL CHECK (cause IN ('captured', 'superseded', 'written', 'corrected', 'withdrawn', 'undone', 'restored', 'observed')),
    replaced_by TEXT REFERENCES memory_items (id),
    position INTEGER NOT NULL,
    PRIMARY KEY (item_id, revision)
  ) STRICT;
  INSERT INTO memory_revisions_next (rowid, item_id, revision, state, text, source_id, cause, replaced_by, position)
    SELECT rowid, item_id, revision, state, text, source_id, cause, replaced_by, position FROM memory_revisions ORDER BY rowid;
  DROP TRIGGER memory_revisions_stay;
  DROP TRIGGER memory_revisions_remain;
  DROP TABLE memory_revisions;
  ALTER TABLE memory_revisions_next RENAME TO memory_revisions;
  CREATE TRIGGER memory_revisions_stay BEFORE UPDATE ON memory_revisions BEGIN SELECT RAISE(ABORT, 'A revision never changes'); END;
  CREATE TRIGGER memory_revisions_remain BEFORE DELETE ON memory_revisions BEGIN SELECT RAISE(ABORT, 'A revision is never deleted'); END;
  CREATE VIEW memory_current AS
    SELECT item.id, revision.revision, item.scope, item.discussion_id, item.topic, item.kind, item.decision_id, revision.state, revision.text, revision.source_id, revision.cause, revision.replaced_by, revision.position
    FROM memory_items AS item JOIN memory_revisions AS revision ON revision.item_id = item.id
    WHERE revision.revision = (SELECT max(latest.revision) FROM memory_revisions AS latest WHERE latest.item_id = item.id);
`;
