/**
 * What the groups of the knowledge need. The group itself is never saved, because it follows from what was merged or dropped.
 * A source can be without a discussion now: a rule or a correction from the page of a project was said in none.
 */
const tables = `
  -- 1 when whoever reported it said that it also holds for a feature that does not exist yet, or when the person wrote it down as a rule.
  ALTER TABLE memory_items ADD COLUMN is_lasting INTEGER NOT NULL DEFAULT 0 CHECK (is_lasting IN (0, 1));
  CREATE INDEX memory_lasting_items ON memory_items (id) WHERE is_lasting = 1;
  CREATE INDEX memory_items_by_topic ON memory_items (topic);

  -- Where the person put a record by hand. Nothing else moves it then.
  CREATE TABLE memory_placements (
    item_id TEXT PRIMARY KEY REFERENCES memory_items (id),
    place TEXT NOT NULL CHECK (place IN ('rule', 'work', 'past'))
  ) STRICT;

  -- Records of a big topic that the person wants to send in full with the next message.
  CREATE TABLE memory_requests (
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    item_id TEXT NOT NULL REFERENCES memory_items (id),
    PRIMARY KEY (discussion_id, item_id)
  ) STRICT;

  -- The topics whose list of titles went along, so that a session gets each list once. JSON.
  ALTER TABLE memory_manifests ADD COLUMN listed TEXT NOT NULL DEFAULT '[]';

  CREATE TABLE memory_sources_next (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES memory_items (id),
    -- Empty when the person wrote it on the page of the project.
    discussion_id TEXT REFERENCES discussions (id),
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
  INSERT INTO memory_sources_next (rowid, id, item_id, discussion_id, entry_id, comment_id, excerpt, start_offset, end_offset, quote, reported_by_run_id, position)
    SELECT rowid, id, item_id, discussion_id, entry_id, comment_id, excerpt, start_offset, end_offset, quote, reported_by_run_id, position FROM memory_sources ORDER BY rowid;
  DROP TRIGGER memory_sources_stay;
  DROP TABLE memory_sources;
  ALTER TABLE memory_sources_next RENAME TO memory_sources;
  CREATE INDEX memory_sources_by_item ON memory_sources (item_id);
  CREATE INDEX memory_sources_by_discussion ON memory_sources (discussion_id);
  CREATE TRIGGER memory_sources_stay BEFORE UPDATE ON memory_sources BEGIN SELECT RAISE(ABORT, 'A source never changes'); END;

  DROP VIEW memory_current;
  CREATE VIEW memory_current AS
    SELECT item.id, revision.revision, item.scope, item.discussion_id, item.topic, item.kind, item.decision_id, item.is_lasting, revision.state, revision.text, revision.source_id, revision.cause, revision.replaced_by, revision.position
    FROM memory_items AS item JOIN memory_revisions AS revision ON revision.item_id = item.id
    WHERE revision.revision = (SELECT max(latest.revision) FROM memory_revisions AS latest WHERE latest.item_id = item.id);
`;

/** The record in which the person agreed to the first rules of Octave's own project. A profile without it gets none of them. */
export const agreedRules = "ef9185f8-5f3e-414d-831d-f94316968536";

/** `from`: the older record that says the same. The rule takes its place and its source, and it stays readable as it was. */
export const firstRules: readonly { id: string; topic: string; text: string; from?: string }[] = [
  { id: "first-rule-1", topic: "Unfinished work", text: "Never discard unfinished work or uncommitted changes." },
  { id: "first-rule-2", topic: "Session consistency", text: "Keep Discussion and Implementation sessions consistent.", from: "e963611c-1cbc-497a-a21e-3818508396b5" },
  { id: "first-rule-3", topic: "Keyboard shortcuts", text: "Offer keyboard shortcuts wherever practical.", from: "efd1b9cc-0896-4374-beed-7a0a21be13f5" },
  { id: "first-rule-4", topic: "UI changes", text: "For UI changes, run UI tests and provide screenshots.", from: "943380e6-0ef0-42d6-a1be-932b82bd107c" },
  { id: "first-rule-5", topic: "AGENTS.md", text: "Don't add things like test scenario lists to AGENTS.md.", from: "786de228-8ee1-4d49-b95e-4a562792e194" },
];

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
const everywhere = "Say which directory each terminal command runs from.";
const tick = `UPDATE memory_clock SET position = position + 1 WHERE EXISTS (SELECT 1 FROM memory_items WHERE id = ${quote(agreedRules)});`;

/** The source of the older record, or of the agreement. */
function addRule({ id, topic, text, from }: (typeof firstRules)[number], scope: "project" | "personal" = "project", unless = "0") {
  const agreed = `EXISTS (SELECT 1 FROM memory_items WHERE id = ${quote(agreedRules)}) AND NOT (${unless})`;
  const isAdded = `EXISTS (SELECT 1 FROM memory_items WHERE id = ${quote(id)})`;
  const older = from === undefined ? "NULL" : `(SELECT id FROM memory_current WHERE id = ${quote(from)} AND state = 'active')`;
  return `
  ${tick}
  INSERT INTO memory_items (id, scope, topic, kind, is_lasting) SELECT ${quote(id)}, '${scope}', ${quote(topic)}, 'preference', 1 WHERE ${agreed};
  ${scope === "project" ? `INSERT INTO memory_item_projects (item_id, project_id) SELECT ${quote(id)}, project_id FROM memory_item_projects WHERE item_id = ${quote(agreedRules)} AND ${isAdded};` : ""}
  INSERT INTO memory_sources (id, item_id, discussion_id, entry_id, comment_id, excerpt, start_offset, end_offset, quote, reported_by_run_id, position)
    SELECT ${quote(`${id}-source`)}, ${quote(id)}, discussion_id, entry_id, comment_id, excerpt, start_offset, end_offset, quote, reported_by_run_id, position
    FROM memory_sources WHERE id = (SELECT source_id FROM memory_current WHERE id = coalesce(${older}, ${quote(agreedRules)})) AND ${isAdded};
  INSERT INTO memory_revisions (item_id, revision, state, text, source_id, cause, position)
    SELECT ${quote(id)}, 1, 'active', ${quote(text)}, ${quote(`${id}-source`)}, 'written', position FROM memory_clock WHERE ${isAdded};
  ${tick}
  INSERT INTO memory_revisions (item_id, revision, state, text, source_id, cause, replaced_by, position)
    SELECT item.id, item.revision + 1, 'superseded', item.text, item.source_id, 'superseded', ${quote(id)}, (SELECT position FROM memory_clock)
    FROM memory_current AS item WHERE item.id = ${older} AND ${isAdded};`;
}

/** What holds in all projects is a rule already, so this one is only added where nobody has said it. */
const isSaidEverywhere = `SELECT EXISTS (SELECT 1 FROM memory_current WHERE scope = 'personal' AND state = 'active' AND kind IN ('decision', 'preference') AND (text LIKE '%director%' OR text LIKE '%folder%') AND text LIKE '%command%')`;

export const groupsMigration = `${tables}${firstRules.map((rule) => addRule(rule)).join("")}${addRule({ id: "first-rule-6", topic: "Terminal commands", text: everywhere }, "personal", isSaidEverywhere)}
`;
