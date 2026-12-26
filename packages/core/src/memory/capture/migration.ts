/**
 * Everything here is written by the core. `memory_index` is the only table that can be thrown away: it is made from the others.
 * A position is a place in one count of the whole profile, so "later" means the same for messages, edits and discussions.
 */
export const memoryMigration = `
  CREATE TABLE memory_clock (only_row INTEGER PRIMARY KEY CHECK (only_row = 1), position INTEGER NOT NULL) STRICT;

  -- What became of each message of the person since this version. Older ones are not here, and nothing is read out of them.
  CREATE TABLE memory_deliveries (
    submission_id TEXT PRIMARY KEY,
    -- What an agent calls it. Says nothing about the message.
    ref TEXT NOT NULL UNIQUE,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    run_id TEXT NOT NULL REFERENCES runs (id),
    session_id TEXT,
    -- Empty while the message is no part of the discussion.
    entry_id TEXT UNIQUE,
    position INTEGER NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'read', 'returned', 'uncertain')),
    -- 1 for the message that began a run.
    is_prompt INTEGER NOT NULL,
    -- 1 when Octave wrote the text, such as the launch of an implementation.
    is_generated INTEGER NOT NULL,
    comments TEXT NOT NULL,
    -- Why nobody can say yet whether the message holds something to keep.
    gap TEXT CHECK (gap IN ('tool-unavailable', 'interrupted', 'rejected', 'correction')),
    gap_state TEXT NOT NULL DEFAULT 'none' CHECK (gap_state IN ('none', 'covered', 'open', 'uncertain', 'given-up')),
    gap_attempts INTEGER NOT NULL DEFAULT 0,
    -- When its run ended, in milliseconds.
    checked_at INTEGER
  ) STRICT;
  CREATE INDEX memory_deliveries_by_discussion ON memory_deliveries (discussion_id, position);
  CREATE INDEX memory_deliveries_by_run ON memory_deliveries (run_id);
  CREATE INDEX memory_gaps ON memory_deliveries (discussion_id) WHERE gap_state = 'open';

  -- What agents said through the tool of Octave. A report waits until its messages are known to be read.
  CREATE TABLE memory_reports (
    id INTEGER PRIMARY KEY,
    -- The same report of the same run counts once.
    key TEXT NOT NULL UNIQUE,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    run_id TEXT NOT NULL REFERENCES runs (id),
    -- The last message that the agent had read when it reported.
    read_through INTEGER NOT NULL,
    items TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('waiting', 'done')),
    -- One fixed code for each item.
    outcomes TEXT
  ) STRICT;
  CREATE INDEX memory_reports_waiting ON memory_reports (discussion_id) WHERE status = 'waiting';

  -- What the tool costs during a turn. The tokens are part of the turn, and nobody reports them apart from it.
  CREATE TABLE memory_tool_use (
    connection_id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    is_offered INTEGER NOT NULL DEFAULT 0,
    calls INTEGER NOT NULL DEFAULT 0,
    input_characters INTEGER NOT NULL DEFAULT 0,
    note_characters INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE memory_items (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('discussion', 'project', 'shared', 'personal')),
    discussion_id TEXT REFERENCES discussions (id),
    topic TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('decision', 'preference', 'problem', 'proposal', 'observation')),
    -- The decision that the person wrote down. The two always say the same.
    decision_id TEXT UNIQUE REFERENCES decisions (id),
    CHECK ((scope = 'discussion') = (discussion_id IS NOT NULL))
  ) STRICT;
  CREATE INDEX memory_items_by_discussion ON memory_items (discussion_id);

  CREATE TABLE memory_item_projects (
    item_id TEXT NOT NULL REFERENCES memory_items (id),
    project_id TEXT NOT NULL REFERENCES projects (id),
    PRIMARY KEY (item_id, project_id)
  ) STRICT;
  CREATE INDEX memory_items_by_project ON memory_item_projects (project_id);

  -- Where a revision comes from. Private to the project of its discussion, whoever may read the item.
  CREATE TABLE memory_sources (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES memory_items (id),
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    -- Empty when the person wrote it into the memory directly.
    entry_id TEXT REFERENCES entries (id),
    comment_id TEXT,
    excerpt TEXT NOT NULL,
    start_offset INTEGER,
    end_offset INTEGER,
    -- The passage that a comment is about, as JSON. Never the words of the person.
    quote TEXT,
    reported_by_run_id TEXT REFERENCES runs (id),
    position INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX memory_sources_by_item ON memory_sources (item_id);
  CREATE INDEX memory_sources_by_discussion ON memory_sources (discussion_id);

  CREATE TABLE memory_revisions (
    item_id TEXT NOT NULL REFERENCES memory_items (id),
    revision INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'tentative', 'deferred', 'abandoned', 'superseded', 'withdrawn')),
    text TEXT NOT NULL,
    source_id TEXT NOT NULL REFERENCES memory_sources (id),
    -- 'captured' and 'superseded' come from a report. The person did everything else.
    cause TEXT NOT NULL CHECK (cause IN ('captured', 'superseded', 'written', 'corrected', 'withdrawn', 'undone', 'restored')),
    replaced_by TEXT REFERENCES memory_items (id),
    position INTEGER NOT NULL,
    PRIMARY KEY (item_id, revision)
  ) STRICT;

  CREATE TRIGGER memory_items_stay BEFORE UPDATE ON memory_items BEGIN SELECT RAISE(ABORT, 'A memory never changes its scope'); END;
  CREATE TRIGGER memory_sources_stay BEFORE UPDATE ON memory_sources BEGIN SELECT RAISE(ABORT, 'A source never changes'); END;
  CREATE TRIGGER memory_revisions_stay BEFORE UPDATE ON memory_revisions BEGIN SELECT RAISE(ABORT, 'A revision never changes'); END;
  CREATE TRIGGER memory_revisions_remain BEFORE DELETE ON memory_revisions BEGIN SELECT RAISE(ABORT, 'A revision is never deleted'); END;

  CREATE VIEW memory_current AS
    SELECT item.id, revision.revision, item.scope, item.discussion_id, item.topic, item.kind, item.decision_id, revision.state, revision.text, revision.source_id, revision.cause, revision.replaced_by, revision.position
    FROM memory_items AS item JOIN memory_revisions AS revision ON revision.item_id = item.id
    WHERE revision.revision = (SELECT max(latest.revision) FROM memory_revisions AS latest WHERE latest.item_id = item.id);

  CREATE TABLE memory_exclusions (
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    item_id TEXT NOT NULL REFERENCES memory_items (id),
    PRIMARY KEY (discussion_id, item_id)
  ) STRICT;

  -- What each run was given, as references. Delivered only once its agent has shown that it read the prompt.
  CREATE TABLE memory_manifests (
    -- Checked at the end of the change, so it can be written before its run.
    run_id TEXT PRIMARY KEY REFERENCES runs (id) DEFERRABLE INITIALLY DEFERRED,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    session_id TEXT NOT NULL,
    selected TEXT NOT NULL,
    injected TEXT NOT NULL,
    characters INTEGER NOT NULL,
    delivered_at INTEGER
  ) STRICT;
  CREATE INDEX memory_manifests_by_session ON memory_manifests (session_id);
  CREATE INDEX memory_manifests_by_discussion ON memory_manifests (discussion_id);

  -- Requests that read gaps again. They are no runs, and each one counts before it starts, so a crash cannot give it back.
  CREATE TABLE memory_jobs (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'cancelled', 'failed', 'uncertain')),
    -- A fixed code.
    reason TEXT,
    agent TEXT NOT NULL,
    -- The last message that was read when it started.
    watermark INTEGER NOT NULL,
    submission_ids TEXT NOT NULL,
    token_limit INTEGER NOT NULL,
    source TEXT CHECK (source IN ('live', 'replay', 'sample')),
    usage TEXT,
    rates TEXT,
    started_at INTEGER NOT NULL,
    outcomes TEXT
  ) STRICT;

  -- Statements and topics, never the words they came from.
  CREATE VIRTUAL TABLE memory_index USING fts5(item_id UNINDEXED, statement, topic, tokenize = "porter unicode61 remove_diacritics 2");

  -- Decisions that the person wrote down before. Nothing else is taken from the past.
  INSERT INTO memory_items (id, scope, discussion_id, topic, kind, decision_id)
    SELECT lower(hex(randomblob(16))), 'discussion', discussion_id, 'Decision', 'decision', id FROM decisions ORDER BY rowid;
  INSERT INTO memory_sources (id, item_id, discussion_id, entry_id, excerpt, position)
    SELECT lower(hex(randomblob(16))), item.id, decision.discussion_id, decision.source_entry_id, decision.text, item.rowid
    FROM memory_items AS item JOIN decisions AS decision ON decision.id = item.decision_id;
  INSERT INTO memory_revisions (item_id, revision, state, text, source_id, cause, position)
    SELECT source.item_id, 1, decision.status, decision.text, source.id, 'written', source.position
    FROM memory_sources AS source JOIN memory_items AS item ON item.id = source.item_id JOIN decisions AS decision ON decision.id = item.decision_id;
  INSERT INTO memory_clock (only_row, position) SELECT 1, count(*) FROM decisions;
`;
