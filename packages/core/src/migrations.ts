import { discussionRunnerMigration, runnerStorageMigration, remoteRunMigration } from "./runners/discussions.ts";
import { historyMigration } from "./session-history.ts";
import type { DatabaseSync } from "node:sqlite";
import { cleanupDroppedMigration, cleanupMigration } from "./cleanup/migration.ts";
import { featureBranchesMigration } from "./features/migration.ts";
import { turnsMigration } from "./turns/migration.ts";
import { completionMigration, squashMigration } from "./completion/migration.ts";
import { designCommentsMigration } from "./designs/comment-store.ts";
import { designsMigration, phoneSizesMigration, questionPaneMigration, setAsideMigration, studioMapMigration } from "./designs/migration.ts";
import { StartupError } from "./errors.ts";
import { briefsMigration, briefUpdatesMigration, livingBriefsMigration } from "./brief/migration.ts";
import { ideasMigration, settledSuggestionsMigration } from "./ideas/migration.ts";
import { implementationsMigration, projectToolsMigration } from "./implementations/migration.ts";
import { lifecycleMigration } from "./memory/lifecycle/migration.ts";
import { memoryMigration } from "./memory/capture/migration.ts";
import { memorySettingsMigration } from "./memory/capture/settings-migration.ts";
import { recentSessionsMigration } from "./recent-sessions.ts";
import { groupsMigration } from "./memory/capture/groups-migration.ts";
import { resolvedMigration } from "./memory/capture/resolved-migration.ts";
import { reviewMigration } from "./review/migration.ts";

const activityMigration = `ALTER TABLE runs ADD COLUMN activity_count INTEGER;
   CREATE TABLE run_activity (
     id INTEGER PRIMARY KEY,
     run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
     call_id TEXT NOT NULL,
     title TEXT NOT NULL,
     status TEXT NOT NULL,
     detail TEXT NOT NULL,
     UNIQUE(run_id, call_id)
   ) STRICT;`;

const disabledAgentsMigration = `-- Agents that the person turned off. An agent without a row is on, also one that a later version adds.
   CREATE TABLE disabled_agents (backend_id TEXT PRIMARY KEY) STRICT;`;

const eventsMigration = `-- NULL distinguishes runs from before activity recording.
   ALTER TABLE runs ADD COLUMN recorded INTEGER;
   ALTER TABLE runs ADD COLUMN context_prefix TEXT;
   CREATE TABLE run_events (
     run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
     at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
     kind TEXT NOT NULL,
     detail TEXT NOT NULL
   ) STRICT;
   CREATE INDEX events_of_run ON run_events(run_id);
   CREATE TRIGGER permission_started AFTER INSERT ON permission_requests BEGIN
     INSERT INTO run_events(run_id,kind,detail) VALUES(new.run_id,'permission',json_object('id',new.id,'status',new.status));
   END;
   CREATE TRIGGER permission_changed AFTER UPDATE OF status ON permission_requests BEGIN
     INSERT INTO run_events(run_id,kind,detail) VALUES(new.run_id,'permission',json_object('id',new.id,'status',new.status));
   END;
   CREATE TABLE knowledge_dates (
     item_id TEXT NOT NULL, revision INTEGER NOT NULL,
     at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
     PRIMARY KEY(item_id,revision)
   ) STRICT;
   CREATE TRIGGER knowledge_dated AFTER INSERT ON memory_revisions BEGIN
     INSERT INTO knowledge_dates(item_id,revision) VALUES(new.item_id,new.revision);
   END;`;

const threadMigration = "ALTER TABLE discussions ADD COLUMN focus TEXT; ALTER TABLE discussions ADD COLUMN question_notes TEXT;";

const commitSettingsMigration = `CREATE TABLE commit_settings (
     only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
     details_width INTEGER NOT NULL
   ) STRICT;`;

/** Append only. The position in this list is the schema version. */
export const migrations: readonly string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    position INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE discussions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    home_project_id TEXT NOT NULL REFERENCES projects (id),
    position INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE discussion_links (
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    project_id TEXT NOT NULL REFERENCES projects (id),
    PRIMARY KEY (discussion_id, project_id)
  ) STRICT;

  CREATE TABLE drafts (
    discussion_id TEXT PRIMARY KEY REFERENCES discussions (id),
    text TEXT NOT NULL
  ) STRICT;

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    submission_id TEXT NOT NULL UNIQUE,
    connection_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('streaming', 'waiting', 'completed', 'interrupted')),
    last_sequence INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE UNIQUE INDEX one_live_run_per_discussion ON runs (discussion_id) WHERE status IN ('streaming', 'waiting');

  CREATE TABLE entries (
    position INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    run_id TEXT NOT NULL REFERENCES runs (id),
    role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
    text TEXT NOT NULL
  ) STRICT;

  CREATE INDEX entries_by_discussion ON entries (discussion_id, position);

  CREATE TABLE permission_requests (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs (id),
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'allowed', 'denied', 'expired'))
  ) STRICT;
  `,
  `
  CREATE TABLE window_settings (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    sidebar_width INTEGER NOT NULL
  ) STRICT;
  `,
  // M1. Agent choices are JSON: always read and written whole, and never searched.
  `
  CREATE TABLE agent_sessions (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    backend_id TEXT NOT NULL,
    provider_session_id TEXT
  ) STRICT;

  -- A CHECK cannot be changed in place, so the table is replaced. Every M0 run came from the sample agent.
  CREATE TABLE new_runs (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    submission_id TEXT NOT NULL UNIQUE,
    connection_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('streaming', 'waiting', 'stopping', 'completed', 'cancelled', 'failed', 'interrupted')),
    last_sequence INTEGER NOT NULL DEFAULT 0,
    failure TEXT,
    origin TEXT NOT NULL CHECK (origin IN ('user', 'scenario')),
    session_id TEXT REFERENCES agent_sessions (id),
    agent TEXT NOT NULL,
    effective_agent TEXT,
    usage TEXT
  ) STRICT;
  INSERT INTO new_runs (rowid, id, discussion_id, submission_id, connection_id, status, last_sequence, origin, agent)
    SELECT rowid, id, discussion_id, submission_id, connection_id, status, last_sequence,
      CASE submission_id WHEN 'submission-oes-checkout' THEN 'scenario' ELSE 'user' END,
      '{"backendId":"sample","modelId":null,"thinkingId":null}'
    FROM runs ORDER BY rowid;
  DROP TABLE runs;
  ALTER TABLE new_runs RENAME TO runs;
  CREATE UNIQUE INDEX one_live_run_per_discussion ON runs (discussion_id) WHERE status IN ('streaming', 'waiting', 'stopping');
  CREATE INDEX runs_by_discussion ON runs (discussion_id);
  CREATE INDEX entries_by_run ON entries (run_id);
  CREATE INDEX requests_by_run ON permission_requests (run_id);

  -- Text of a reply that is still growing. It moves into its entry when the run ends.
  CREATE TABLE entry_chunks (
    position INTEGER PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES entries (id),
    text TEXT NOT NULL
  ) STRICT;
  CREATE INDEX chunks_by_entry ON entry_chunks (entry_id, position);

  ALTER TABLE projects ADD COLUMN agent_override TEXT;
  ALTER TABLE discussions ADD COLUMN agent TEXT;
  ALTER TABLE discussions ADD COLUMN closed_at TEXT;
  ALTER TABLE discussions ADD COLUMN title_is_provisional INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE workspace_settings (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    default_agent TEXT
  ) STRICT;

  -- What the backends offered when they were last asked, so a start needs no agent process.
  CREATE TABLE agent_catalog (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    content TEXT NOT NULL
  ) STRICT;

  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    source_entry_id TEXT NOT NULL REFERENCES entries (id),
    text TEXT NOT NULL,
    rationale TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'withdrawn'))
  ) STRICT;

  CREATE TABLE briefs (
    discussion_id TEXT PRIMARY KEY REFERENCES discussions (id),
    content TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- A decision that the user writes down directly has no message it came from.
  CREATE TABLE decisions_next (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    source_entry_id TEXT REFERENCES entries (id),
    text TEXT NOT NULL,
    rationale TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'withdrawn'))
  ) STRICT;
  INSERT INTO decisions_next SELECT id, discussion_id, source_entry_id, text, rationale, status FROM decisions ORDER BY rowid;
  DROP TABLE decisions;
  ALTER TABLE decisions_next RENAME TO decisions;
  `,
  `
  -- Empty for older runs of a person, because nobody wrote down whether they were real or a replay.
  ALTER TABLE runs ADD COLUMN source TEXT CHECK (source IN ('live', 'replay', 'sample'));
  UPDATE runs SET source = 'sample' WHERE origin = 'scenario' OR json_extract(agent, '$.backendId') IN ('sample', 'sample-plain', 'sample-missing');
  -- The prices at the time of the run, as JSON.
  ALTER TABLE runs ADD COLUMN rates TEXT;

  CREATE TABLE rate_cache (
    only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
    content TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- Notes on passages of a reply. The offsets count in the text as it is shown.
  CREATE TABLE passage_comments (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    entry_id TEXT NOT NULL REFERENCES entries (id),
    start_offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL,
    quote TEXT NOT NULL,
    place INTEGER NOT NULL,
    places INTEGER NOT NULL,
    text TEXT NOT NULL,
    -- The run that sent it. Empty while it belongs to the draft.
    run_id TEXT REFERENCES runs (id)
  ) STRICT;
  CREATE INDEX unsent_comments ON passage_comments (discussion_id) WHERE run_id IS NULL;
  `,
  `
  -- Messages that were written while an agent worked. One that was read has an entry as well, and the others are in no transcript.
  CREATE TABLE steers (
    -- The submission ID.
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL REFERENCES discussions (id),
    -- The run that worked when it was sent.
    run_id TEXT NOT NULL REFERENCES runs (id),
    text TEXT NOT NULL,
    -- The part that was typed, without the comments.
    draft TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'read', 'returned', 'uncertain')),
    -- The run that read it. It can be a new one.
    reader_run_id TEXT REFERENCES runs (id),
    -- What the person did with one that was not read.
    resolution TEXT CHECK (resolution IN ('edit', 'discard', 'resent'))
  ) STRICT;
  CREATE INDEX open_steers ON steers (discussion_id) WHERE status <> 'read' AND resolution IS NULL;

  -- Set while the comment is part of such a message. It leaves the draft then, and can come back.
  ALTER TABLE passage_comments ADD COLUMN steer_id TEXT REFERENCES steers (id);
  DROP INDEX unsent_comments;
  CREATE INDEX unsent_comments ON passage_comments (discussion_id) WHERE run_id IS NULL AND steer_id IS NULL;

  -- What each agent last said about its subscription, as JSON.
  CREATE TABLE agent_quota (
    backend_id TEXT PRIMARY KEY,
    content TEXT NOT NULL
  ) STRICT;
  `,
  ideasMigration,
  settledSuggestionsMigration,
  designsMigration,
  briefsMigration,
  reviewMigration,
  implementationsMigration,
  `ALTER TABLE permission_requests ADD COLUMN session_approval TEXT CHECK (session_approval IN ('available', 'granted'));`,
  `ALTER TABLE permission_requests ADD COLUMN after_entry_id TEXT REFERENCES entries(id);`,
  memoryMigration,
  completionMigration,
  `ALTER TABLE projects ADD COLUMN auto_permissions INTEGER NOT NULL DEFAULT 0 CHECK (auto_permissions IN (0, 1));`,
  lifecycleMigration,
  `ALTER TABLE runs ADD COLUMN started_ms INTEGER;
   ALTER TABLE runs ADD COLUMN finished_ms INTEGER;`,
  memorySettingsMigration,
  `ALTER TABLE discussion_links ADD COLUMN research INTEGER NOT NULL DEFAULT 0 CHECK (research IN (0, 1));
   ALTER TABLE brief_drafts ADD COLUMN research_incomplete INTEGER NOT NULL DEFAULT 0 CHECK (research_incomplete IN (0, 1));`,
  `ALTER TABLE design_revisions ADD COLUMN studio_path TEXT;
   ALTER TABLE design_revisions ADD COLUMN studio_digest TEXT;`,
  `ALTER TABLE projects ADD COLUMN sidebar_order TEXT;`,
  `ALTER TABLE discussions ADD COLUMN agent_title TEXT CHECK (agent_title IN ('first', 'refine'));`,
  `ALTER TABLE brief_revisions ADD COLUMN mockup_html TEXT;
   ALTER TABLE implementations ADD COLUMN mockup_exported INTEGER CHECK (mockup_exported IN (0, 1));`,
  historyMigration,
  `CREATE TABLE transcript_images (
     discussion TEXT NOT NULL REFERENCES discussions(id) ON DELETE CASCADE,
     message TEXT NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL, media TEXT NOT NULL,
     PRIMARY KEY (discussion, message, path)
   );
   CREATE INDEX image_digest ON transcript_images(digest);
   CREATE TABLE discussion_archives (
     discussion TEXT PRIMARY KEY REFERENCES discussions(id) ON DELETE CASCADE,
     digest TEXT NOT NULL
   );`,
  designCommentsMigration,
  // Both parent branches used the preceding version, one for comments and one for reply links.
  // Ensure either profile gets the missing table without replacing its existing data.
  `${designCommentsMigration}
   CREATE TABLE IF NOT EXISTS reply_designs (
     run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
     revision_id TEXT NOT NULL REFERENCES design_revisions(id) ON DELETE CASCADE,
     change TEXT NOT NULL,
     PRIMARY KEY (run_id, revision_id)
   );`,
  `CREATE TABLE pinned_models (
     backend_id TEXT NOT NULL,
     model_id TEXT NOT NULL,
     PRIMARY KEY (backend_id, model_id)
   ) STRICT;`,
  livingBriefsMigration,
  `ALTER TABLE runs ADD COLUMN background_checks TEXT;`,
  `ALTER TABLE runs ADD COLUMN quick_replies TEXT;`,
  `ALTER TABLE discussions ADD COLUMN note TEXT;`,
  `-- What is written in a dialog, before there is a session for it. That of a session is in drafts.
   CREATE TABLE prompt_drafts (
     project_id TEXT NOT NULL REFERENCES projects (id),
     type TEXT NOT NULL CHECK (type IN ('discussion', 'implementation', 'quick-fix')),
     -- Where a quick fix was asked for. Empty for the project itself.
     discussion_id TEXT REFERENCES discussions (id),
     text TEXT NOT NULL
   ) STRICT;
   CREATE UNIQUE INDEX one_prompt_per_place ON prompt_drafts (project_id, type, ifnull(discussion_id, ''));`,
  `CREATE TABLE brief_pages (
     brief_id TEXT NOT NULL REFERENCES brief_revisions(id) ON DELETE CASCADE,
     design_id TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY (brief_id, design_id)
   );
   ALTER TABLE design_revisions ADD COLUMN flows TEXT;
   ALTER TABLE design_directions ADD COLUMN screen TEXT;
   ALTER TABLE design_directions ADD COLUMN orders TEXT;
   ALTER TABLE design_directions ADD COLUMN trial TEXT;
   ALTER TABLE design_directions ADD COLUMN membership TEXT;
   ALTER TABLE design_approvals ADD COLUMN ended TEXT;
   UPDATE design_approvals SET ended = 'replaced' WHERE rowid NOT IN (
     SELECT max(a.rowid) FROM design_approvals a JOIN design_revisions r ON r.id=a.revision_id
     JOIN design_directions d ON d.id=r.direction_id GROUP BY d.discussion_id
   );`,
  resolvedMigration,
  `-- Without a connection, a run waits, and says why it could not go on.
   ALTER TABLE runs ADD COLUMN outage TEXT;
   ALTER TABLE runs ADD COLUMN pause TEXT;

   -- A CHECK cannot be changed in place, so the table is replaced. A queued message waits for its turn in Octave.
   CREATE TABLE new_steers (
     id TEXT PRIMARY KEY,
     discussion_id TEXT NOT NULL REFERENCES discussions (id),
     -- The run that worked when it was sent, or the last one before a queued message.
     run_id TEXT NOT NULL REFERENCES runs (id),
     text TEXT NOT NULL,
     draft TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('pending', 'read', 'returned', 'uncertain', 'queued')),
     reader_run_id TEXT REFERENCES runs (id),
     resolution TEXT CHECK (resolution IN ('edit', 'discard', 'resent')),
     -- The agent that gets a queued message, as JSON.
     selection TEXT,
     hold TEXT CHECK (hold IN ('stopped', 'attention', 'refused'))
   ) STRICT;
   INSERT INTO new_steers (id, discussion_id, run_id, text, draft, status, reader_run_id, resolution)
     SELECT id, discussion_id, run_id, text, draft, status, reader_run_id, resolution FROM steers ORDER BY rowid;
   DROP TABLE steers;
   ALTER TABLE new_steers RENAME TO steers;
   CREATE INDEX open_steers ON steers (discussion_id) WHERE status <> 'read' AND resolution IS NULL;`,
  turnsMigration,
  activityMigration,
  disabledAgentsMigration,
  threadMigration,
  eventsMigration,
  commitSettingsMigration,
  cleanupMigration,
  `-- The quote is an open question of the brief, and the text answers it.
   ALTER TABLE passage_comments ADD COLUMN is_question INTEGER NOT NULL DEFAULT 0;`,
  phoneSizesMigration,
  `ALTER TABLE design_revisions ADD COLUMN tweaks TEXT;
   -- A part of a mockup that the person settled with a message.
   CREATE TABLE design_commits (
     revision_id TEXT NOT NULL REFERENCES design_revisions (id) ON DELETE CASCADE,
     part TEXT NOT NULL,
     settings TEXT NOT NULL,
     -- The message that carries it, for as long as that can still come back unread.
     steer_id TEXT REFERENCES steers (id),
     PRIMARY KEY (revision_id, part)
   ) STRICT;`,
  setAsideMigration,
  squashMigration,
  `ALTER TABLE implementation_turns ADD COLUMN changed_paths TEXT;`,
  // Keep the original request/reply distinction while exposing who authored each request.
  `ALTER TABLE entries RENAME COLUMN role TO transport_role;
   ALTER TABLE entries ADD COLUMN role TEXT GENERATED ALWAYS AS (
     CASE WHEN transport_role = 'user' AND (run_id GLOB 'run-peer-question-*' OR run_id GLOB 'run-peer-reply-*')
       THEN 'peer' ELSE transport_role END
   ) VIRTUAL;`,
  `-- A fixed code. Why the account check before a message failed.
   ALTER TABLE runs ADD COLUMN account_problem TEXT;`,
  `ALTER TABLE projects ADD COLUMN setup_command TEXT;`,
  featureBranchesMigration,
  cleanupDroppedMigration,
  `ALTER TABLE implementations ADD COLUMN experiment TEXT;`,
  `-- JSON. The tools and skills that the session last confirmed. NULL when it never did.
   ALTER TABLE agent_sessions ADD COLUMN inventory TEXT;`,
  discussionRunnerMigration,
  `CREATE TABLE discussion_sources(
     discussion TEXT PRIMARY KEY REFERENCES discussion_runners(discussion) ON DELETE CASCADE,
     path TEXT NOT NULL, revision TEXT NOT NULL
   );`,
  `CREATE TABLE remote_setup(
     discussion TEXT PRIMARY KEY REFERENCES discussion_runners(discussion) ON DELETE CASCADE,
     attempt TEXT NOT NULL, stopping INTEGER NOT NULL DEFAULT 0, confirmed INTEGER NOT NULL DEFAULT 0
   );`,
  // An older intent may already have handed off to Git. Only new records
  // can prove that Octave stopped before it attempted the branch move.
  `ALTER TABLE implementation_completions ADD COLUMN git_started INTEGER NOT NULL DEFAULT 1;`,
  `CREATE TABLE brainstorm_sync(
    session TEXT PRIMARY KEY REFERENCES discussion_runners(session) ON DELETE CASCADE,
    files TEXT NOT NULL
  );`,
  `CREATE TABLE remote_tool_results(
    connection TEXT REFERENCES discussion_launches(connection) ON DELETE CASCADE,
    call_id TEXT, response TEXT, PRIMARY KEY(connection, call_id)
  );`,
  runnerStorageMigration,
  `-- A CHECK cannot be changed in place, so the table is replaced. An unfinished idea is a draft of its project.
   CREATE TABLE new_prompt_drafts (
     project_id TEXT NOT NULL REFERENCES projects (id),
     type TEXT NOT NULL CHECK (type IN ('discussion', 'implementation', 'quick-fix', 'idea')),
     -- Where a quick fix was asked for. Empty for the project itself.
     discussion_id TEXT REFERENCES discussions (id),
     text TEXT NOT NULL
   ) STRICT;
   INSERT INTO new_prompt_drafts (project_id, type, discussion_id, text)
     SELECT project_id, type, discussion_id, text FROM prompt_drafts ORDER BY rowid;
   DROP TABLE prompt_drafts;
   ALTER TABLE new_prompt_drafts RENAME TO prompt_drafts;
   CREATE UNIQUE INDEX one_prompt_per_place ON prompt_drafts (project_id, type, ifnull(discussion_id, ''));`,
  `CREATE TABLE file_pane_widths (
     part TEXT PRIMARY KEY CHECK (part IN ('pane', 'tree')),
     width INTEGER NOT NULL
   ) STRICT;`,
  `ALTER TABLE runs ADD COLUMN undelivered TEXT;`,
  studioMapMigration,
  `-- A CHECK cannot be changed in place, so the table is replaced. Its index and triggers go with the old one.
   CREATE TABLE new_permission_requests (
     id TEXT PRIMARY KEY,
     run_id TEXT NOT NULL REFERENCES runs (id),
     discussion_id TEXT NOT NULL REFERENCES discussions (id),
     title TEXT NOT NULL,
     detail TEXT NOT NULL,
     -- Octave refuses a blocked one by itself, without a question.
     status TEXT NOT NULL CHECK (status IN ('pending', 'allowed', 'denied', 'expired', 'blocked')),
     session_approval TEXT CHECK (session_approval IN ('available', 'granted')),
     after_entry_id TEXT REFERENCES entries (id),
     outside_sandbox INTEGER NOT NULL DEFAULT 0 CHECK (outside_sandbox IN (0, 1))
   ) STRICT;
   INSERT INTO new_permission_requests (id, run_id, discussion_id, title, detail, status, session_approval, after_entry_id)
     SELECT id, run_id, discussion_id, title, detail, status, session_approval, after_entry_id FROM permission_requests ORDER BY rowid;
   DROP TABLE permission_requests;
   ALTER TABLE new_permission_requests RENAME TO permission_requests;
   CREATE INDEX requests_by_run ON permission_requests (run_id);
   CREATE TRIGGER permission_started AFTER INSERT ON permission_requests BEGIN
     INSERT INTO run_events(run_id,kind,detail) VALUES(new.run_id,'permission',json_object('id',new.id,'status',new.status));
   END;
   CREATE TRIGGER permission_changed AFTER UPDATE OF status ON permission_requests BEGIN
     INSERT INTO run_events(run_id,kind,detail) VALUES(new.run_id,'permission',json_object('id',new.id,'status',new.status));
   END;`,
  remoteRunMigration,
  `ALTER TABLE runs ADD COLUMN runner_setup TEXT;
   ALTER TABLE steers ADD COLUMN undelivered TEXT;`,
  questionPaneMigration,
  `-- JSON. Why an agent on a runner did not start, without account details and keys.
   ALTER TABLE runs ADD COLUMN start_error TEXT;`,
  projectToolsMigration,
  groupsMigration,

  `ALTER TABLE run_activity ADD COLUMN tool TEXT;
   ALTER TABLE run_activity ADD COLUMN input TEXT;
   ALTER TABLE run_activity ADD COLUMN output TEXT;
   ALTER TABLE run_activity ADD COLUMN started_ms INTEGER;
   ALTER TABLE run_activity ADD COLUMN ended_ms INTEGER;
   ALTER TABLE permission_requests ADD COLUMN call_id TEXT;
   ALTER TABLE runs ADD COLUMN legacy_runner INTEGER;`,
  `ALTER TABLE squash_message_requests ADD COLUMN started_ms INTEGER;`,
  recentSessionsMigration,
  `CREATE TABLE experiment_settings (
     only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
     pane_width INTEGER NOT NULL
   ) STRICT;`,
  `CREATE TABLE octie_templates (id TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE octie_assignments (
     project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     template TEXT NOT NULL REFERENCES octie_templates(id),
     data TEXT NOT NULL, PRIMARY KEY(project, template)
   );`,
  `CREATE TABLE octie_globals (template TEXT PRIMARY KEY REFERENCES octie_templates(id), data TEXT NOT NULL);
   CREATE TABLE octie_schedule (scope TEXT PRIMARY KEY, cron TEXT NOT NULL, cursor INTEGER NOT NULL);
   CREATE TABLE octie_budget (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);`,
  `ALTER TABLE discussions ADD COLUMN octie TEXT;
   CREATE INDEX octie_discussions ON discussions(closed_at) WHERE octie IS NOT NULL;
   CREATE TABLE octie_meter (id INTEGER PRIMARY KEY CHECK(id=1), week INTEGER NOT NULL, used INTEGER NOT NULL);
   CREATE TABLE octie_usage (run TEXT PRIMARY KEY, tokens INTEGER NOT NULL);`,
  briefUpdatesMigration,
];

export function transaction<Result>(database: DatabaseSync, work: () => Result): Result {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite can have taken it back already, and the reason counts more than that.
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}

export function migrate(database: DatabaseSync, list: readonly string[] = migrations, onStep: () => void = () => {}) {
  let { user_version: current } = database.prepare("PRAGMA user_version").get() as { user_version: number };
  if (current > list.length) throw new StartupError("database-newer-than-app");

  // Investigation builds added events before activity or after disabled agents.
  // Main used that last version for threads. Resume with only the missing steps,
  // including when a previous upgrade stopped partway through.
  const first = list.indexOf(activityMigration);
  const events = list.indexOf(eventsMigration);
  if (first >= 0 && current > first && current <= events &&
      database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='run_events'").get()) {
    list = [...list.slice(0, first), eventsMigration, ...list.slice(first, events), ...list.slice(events + 1)];
  }

  // Octies builds used the same versions as recent sessions and experiment settings.
  // Keep their original order through the last Octie step, including after a restart.
  const recent = list.indexOf(recentSessionsMigration);
  if (recent >= 0 && current > recent && current <= recent + 4 &&
      database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='octie_templates'").get() &&
      !database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='experiment_settings'").get()) {
    list = [...list.slice(0, recent), ...list.slice(recent + 2, recent + 5), ...list.slice(recent, recent + 2), ...list.slice(recent + 5)];
  }

  // Builds of the brief progress counts used the first version of Octies for their own step.
  const counts = list.indexOf(briefUpdatesMigration);
  const octies = recent + 2;
  if (recent >= 0 && current > octies && current <= counts &&
      database.prepare("SELECT 1 FROM pragma_table_info('brief_updates') WHERE name = 'outcome_id'").get()) {
    list = [...list.slice(0, octies), briefUpdatesMigration, ...list.slice(octies, counts), ...list.slice(counts + 1)];
  }

  // Replacing a table that others refer to needs this off, and SQLite ignores the switch inside a transaction.
  database.exec("PRAGMA foreign_keys = OFF");
  // Before the merge, the thread build used the first version after
  // resolvedMigration for its two columns. Catch up atomically so a restart
  // never mistakes a partial upgrade for the corresponding main version.
  const fork = migrations.indexOf(resolvedMigration) + 1;
  if (list === migrations && current === fork + 1 && database.prepare("SELECT 1 FROM pragma_table_info('discussions') WHERE name = 'focus'").get()) {
    const throughThreads = migrations.indexOf(threadMigration) + 1;
    try {
      transaction(database, () => {
        for (const sql of migrations.slice(fork, throughThreads - 1)) database.exec(sql);
        if (database.prepare("PRAGMA foreign_key_check").get()) throw new Error("The migration left a broken reference");
        database.exec(`PRAGMA user_version = ${throughThreads}`);
      });
      current = throughThreads;
    } catch (error) {
      throw new StartupError("migration-failed", error);
    }
  }
  list.slice(current).forEach((sql, index) => {
    try {
      transaction(database, () => {
        database.exec(sql);
        if (database.prepare("PRAGMA foreign_key_check").get()) throw new Error("The migration left a broken reference");
        database.exec(`PRAGMA user_version = ${current + index + 1}`);
      });
    } catch (error) {
      throw new StartupError("migration-failed", error);
    }
    onStep();
  });
  database.exec("PRAGMA foreign_keys = ON");
}
