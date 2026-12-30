export const featureBranchesMigration = `
  -- The branch that the briefs of a plan share. Written before Git creates it, and before main changes, so the next start can tell what became of either.
  CREATE TABLE feature_branches (
    discussion_id TEXT PRIMARY KEY REFERENCES discussions (id),
    repository_id TEXT NOT NULL REFERENCES project_repositories (id),
    ref TEXT NOT NULL,
    -- 0 only while Octave creates the branch.
    is_open INTEGER NOT NULL CHECK (is_open IN (0, 1)),
    -- The last attempt to bring it into main. Empty before the first one.
    merge_status TEXT CHECK (merge_status IN ('merging', 'merged', 'failed')),
    operation_id TEXT,
    -- The commit that main gets.
    result TEXT,
    issue TEXT,
    merged_at TEXT
  ) STRICT;
`;
