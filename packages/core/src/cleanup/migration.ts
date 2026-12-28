/** How long Octave waits before it tidies something up. A kind without a row has the time that Octave starts with, or the one of all projects. */
export const cleanupMigration = `
  CREATE TABLE cleanup_timing (
    kind TEXT PRIMARY KEY CHECK (kind IN ('discussions', 'branches')),
    wait TEXT NOT NULL CHECK (wait IN ('24h', '7d', '30d', 'never'))
  ) STRICT;
  CREATE TABLE project_cleanup_timing (
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('discussions', 'branches')),
    wait TEXT NOT NULL CHECK (wait IN ('24h', '7d', '30d', 'never')),
    PRIMARY KEY (project_id, kind)
  ) STRICT;
`;
