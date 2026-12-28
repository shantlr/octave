/** The same table of revisions with one more state and cause: a problem that the person called solved. */
export const resolvedMigration = `
  DROP VIEW memory_current;
  CREATE TABLE memory_revisions_next (
    item_id TEXT NOT NULL REFERENCES memory_items (id),
    revision INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'tentative', 'deferred', 'abandoned', 'superseded', 'resolved', 'withdrawn')),
    text TEXT NOT NULL,
    source_id TEXT NOT NULL REFERENCES memory_sources (id),
    -- 'captured', 'superseded' and 'resolved' come from a report, and 'observed' from evidence. The person did everything else.
    cause TEXT NOT NULL CHECK (cause IN ('captured', 'superseded', 'written', 'corrected', 'withdrawn', 'undone', 'restored', 'observed', 'resolved')),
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
