export const implementationsMigration = `
  -- Work on a repository, in a discussion and a checkout of its own. Where the checkout really is, only the worktree records know.
  CREATE TABLE implementations (
    id TEXT PRIMARY KEY,
    -- Made by the window for each launch, so a repeated click finds the first one.
    launch_id TEXT NOT NULL UNIQUE,
    -- The whole launch as it was asked for, as JSON.
    request TEXT NOT NULL,
    discussion_id TEXT NOT NULL UNIQUE REFERENCES discussions (id),
    planning_discussion_id TEXT REFERENCES discussions (id),
    repository_id TEXT NOT NULL REFERENCES project_repositories (id),
    revision_id TEXT REFERENCES brief_revisions (id),
    -- The words that the agent gets, as JSON.
    scope TEXT NOT NULL,
    base_ref TEXT NOT NULL,
    agent TEXT NOT NULL,
    setup_command TEXT,
    created_at TEXT NOT NULL,
    -- From here on it is progress.
    base TEXT NOT NULL,
    -- One repository can be in several projects, but its worktree records have one ID for it.
    worktree_repository_id TEXT,
    branch TEXT,
    -- Only to show it. Before each use, the checkout is looked up again.
    path TEXT,
    status TEXT NOT NULL CHECK (status IN ('preparing', 'setting-up', 'starting', 'interrupted', 'blocked', 'setup-failed', 'setup-uncertain', 'agent-refused', 'started')),
    setup_state TEXT NOT NULL CHECK (setup_state IN ('none', 'waiting', 'running', 'done', 'failed', 'uncertain', 'skipped')),
    setup_exit_code INTEGER,
    setup_output TEXT NOT NULL DEFAULT '',
    issue TEXT
  ) STRICT;
  CREATE INDEX implementations_by_repository ON implementations (repository_id);
  CREATE TRIGGER implementation_scope_stays
    BEFORE UPDATE OF id, launch_id, request, discussion_id, planning_discussion_id, repository_id, revision_id, scope, base_ref, agent, setup_command, created_at ON implementations
    BEGIN SELECT RAISE(ABORT, 'What was launched never changes'); END;

  -- What the original side of a comment belongs to, when that is not HEAD.
  ALTER TABLE code_comments ADD COLUMN base TEXT;
`;

export const projectToolsMigration = `
  -- JSON. What the checkout on a runner works with, and the keys of what the person goes on without.
  ALTER TABLE implementations ADD COLUMN tools TEXT;
  ALTER TABLE implementations ADD COLUMN without_tools TEXT NOT NULL DEFAULT '[]';
  -- The person can change the setup command of a checkout on a runner. The launch keeps the first one.
  DROP TRIGGER implementation_scope_stays;
  CREATE TRIGGER implementation_scope_stays
    BEFORE UPDATE OF id, launch_id, request, discussion_id, planning_discussion_id, repository_id, revision_id, scope, base_ref, agent, created_at ON implementations
    BEGIN SELECT RAISE(ABORT, 'What was launched never changes'); END;
`;
