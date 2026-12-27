/** Global settings, and what it takes to be careful with messages and sessions from before they existed. */
export const memorySettingsMigration = `
  -- Empty until the person changes something, so a new default reaches everyone who never chose.
  CREATE TABLE memory_settings (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    is_capturing INTEGER NOT NULL,
    -- For requests in the background, in any 24 hours.
    background_tokens INTEGER NOT NULL
  ) STRICT;

  -- 1 for a message that was sent while agents could not report. It is never read for the memory, also not later.
  ALTER TABLE memory_deliveries ADD COLUMN was_off INTEGER NOT NULL DEFAULT 0;
  -- The end of a run only leaves its time here while reporting is on.
  UPDATE memory_deliveries SET was_off = 1 WHERE checked_at IS NULL;

  -- When its connection began, in milliseconds. Empty for those from before.
  ALTER TABLE memory_tool_use ADD COLUMN started_at INTEGER;

  -- Decisions that an agent can have got before Octave kept a record of that. The first migration gave its items the
  -- positions 1, 2, 3 and so on, like their rows. Every later item has a position after its row, because more than items is counted.
  CREATE TABLE memory_older_decisions (item_id TEXT PRIMARY KEY REFERENCES memory_items (id)) STRICT;
  INSERT INTO memory_older_decisions (item_id)
    SELECT item.id FROM memory_items AS item JOIN memory_revisions AS revision ON revision.item_id = item.id AND revision.revision = 1
    WHERE item.decision_id IS NOT NULL AND revision.position = item.rowid AND revision.state = 'active';

  -- What an agent session was started without, so it is not started over for the same reason again.
  CREATE TABLE memory_withheld (
    session_id TEXT NOT NULL REFERENCES agent_sessions (id),
    item_id TEXT NOT NULL,
    PRIMARY KEY (session_id, item_id)
  ) STRICT;
`;
