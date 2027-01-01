import { basename } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { CompletionStore } from "../completion/store.ts";
import type { Experiment, AgentSelection, Implementation, ImplementationIssue, ImplementationScope, ImplementationStatus, LaunchRequest, ProjectTools, SetupState } from "@octave/contracts";

/** What a window does not get. */
export interface StoredImplementation extends Implementation {
  request: LaunchRequest;
  /** The person's own checkout. */
  repositoryPath: string;
  worktreeRepositoryId: string | null;
  path: string | null;
  mockupExported: number | null;
  /** The keys of the tools that the person goes on without. */
  withoutTools: string[];
}

/** Everything that may change after the launch. */
export interface Progress {
  base: string;
  worktreeRepositoryId: string;
  branch: string;
  path: string;
  mockupExported: 0 | 1;
  status: ImplementationStatus;
  tools: ProjectTools | null;
  withoutTools: string[];
  setupCommand: string;
  setupState: SetupState;
  setupExitCode: number | null;
  setupOutput: string;
  issue: ImplementationIssue | null;
  targetRef: string;
}

const columnOf: Record<keyof Progress, string> = {
  base: "base",
  worktreeRepositoryId: "worktree_repository_id",
  branch: "branch",
  path: "path",
  mockupExported: "mockup_exported",
  status: "status",
  tools: "tools",
  withoutTools: "without_tools",
  setupCommand: "setup_command",
  setupState: "setup_state",
  setupExitCode: "setup_exit_code",
  setupOutput: "setup_output",
  issue: "issue",
  targetRef: "target_ref",
};

const select = `
  SELECT i.id, i.request, i.discussion_id AS discussionId, i.planning_discussion_id AS planningDiscussionId, i.repository_id AS repositoryId, r.path AS repositoryPath,
    CASE WHEN i.experiment IS NULL THEN i.scope
      ELSE json_set(i.scope, '$.experiment', json(i.experiment), '$.markdown',
        CASE WHEN json_extract(i.experiment, '$.started') THEN json_extract(i.experiment, '$.requirements') ELSE json_extract(i.scope, '$.markdown') END)
    END AS scope, i.mockup_exported AS mockupExported, i.base_ref AS baseRef, i.agent, i.setup_command AS setupCommand, i.base, i.worktree_repository_id AS worktreeRepositoryId, i.branch, i.path, i.status,
    i.setup_state AS setupState, i.setup_exit_code AS setupExitCode, i.setup_output AS setupOutput, i.issue, i.tools, i.without_tools AS withoutTools, i.target_ref AS targetRef,
    (SELECT kind FROM memory_lifecycle_events WHERE implementation_id = i.id AND kind IN ('dropped', 'resumed') ORDER BY id DESC LIMIT 1) IS 'dropped' AS isDropped
  FROM implementations AS i JOIN project_repositories AS r ON r.id = i.repository_id`;

interface Row extends Omit<StoredImplementation, "request" | "scope" | "agent" | "setup" | "tools" | "withoutTools" | "issue" | "repositoryName" | "isDropped" | "completion"> {
  request: string;
  scope: string;
  agent: string;
  setupState: SetupState;
  setupExitCode: number | null;
  setupOutput: string;
  issue: string | null;
  tools: string | null;
  withoutTools: string;
  isDropped: number;
}

/** The implementations of a profile. The connection belongs to the store of the core. */
export class ImplementationStore {
  readonly #database: DatabaseSync;
  readonly #completions: CompletionStore;

  constructor(database: DatabaseSync, completions: CompletionStore) {
    this.#database = database;
    this.#completions = completions;
  }

  add({ id, request, discussionId, planningDiscussionId, repositoryId, scope, baseRef, agent, setupCommand, base, targetRef }: Pick<StoredImplementation, "id" | "request" | "discussionId" | "planningDiscussionId" | "repositoryId" | "scope" | "baseRef" | "agent" | "setupCommand" | "base" | "targetRef">) {
    this.#database
      .prepare(
        `INSERT INTO implementations (id, launch_id, request, discussion_id, planning_discussion_id, repository_id, revision_id, scope, base_ref, agent, setup_command, created_at, base, target_ref, status, setup_state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'preparing', ?)`,
      )
      .run(
        id,
        request.launchId,
        JSON.stringify(request),
        discussionId,
        planningDiscussionId,
        repositoryId,
        scope.type === "brief" ? scope.revisionId : null,
        JSON.stringify(scope),
        baseRef,
        JSON.stringify(agent),
        setupCommand,
        new Date().toISOString(),
        base,
        targetRef,
        setupCommand === null ? "none" : "waiting",
      );
  }

  saveExperiment(id: string, experiment: Experiment, expected: string) {
    const saved = this.#database.prepare(`UPDATE implementations SET experiment = ?
      WHERE id = ? AND json_extract(scope, '$.experiment') IS NOT NULL
      AND coalesce(json_extract(experiment, '$.started'), 0) = 0
      AND coalesce(json_extract(experiment, '$.revision'), 0) = ?`).run(JSON.stringify(experiment), id, Number(expected));
    if (!saved.changes) throw new Error("The experiment changed. Review the current delivery brief.");
  }

  update(id: string, changes: Partial<Progress>) {
    const entries = Object.entries(changes) as [keyof Progress, SQLInputValue | ImplementationIssue | ProjectTools | string[]][];
    if (entries.length === 0) return;
    const values = entries.map(([, value]) => (typeof value === "object" && value !== null ? JSON.stringify(value) : (value as SQLInputValue)));
    this.#database.prepare(`UPDATE implementations SET ${entries.map(([name]) => `${columnOf[name]} = ?`).join(", ")} WHERE id = ?`).run(...values, id);
  }

  find(id: string) {
    return this.#read(`${select} WHERE i.id = ?`, id)[0];
  }

  findByDiscussion(discussionId: string) {
    return this.#read(`${select} WHERE i.discussion_id = ?`, discussionId)[0];
  }

  findByLaunch(launchId: string) {
    return this.#read(`${select} WHERE i.launch_id = ?`, launchId)[0];
  }

  /** Without those that cannot be read. Their discussions say so, and nothing starts there. */
  all() {
    const ids = this.#database.prepare(`SELECT id FROM implementations ORDER BY rowid`).all() as { id: string }[];
    try {
      return this.#read(`${select} ORDER BY i.rowid`);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return ids.flatMap(({ id }) => {
        try {
          return this.find(id) ?? [];
        } catch (problem) {
          if (!(problem instanceof SyntaxError)) throw problem;
          return [];
        }
      });
    }
  }

  snapshot(): Implementation[] {
    return this.all().map(toView);
  }

  /** Linked worktrees share refs even when registered as different project repositories. */
  branchRefs(worktreeRepositoryId: string) {
    const rows = this.#database.prepare("SELECT branch FROM implementations WHERE worktree_repository_id = ? AND branch IS NOT NULL").all(worktreeRepositoryId);
    return new Set(rows.map(({ branch }) => `refs/heads/${branch}`));
  }

  /** The command of the last launch in this repository, also when it was none. */
  lastSetupCommand(repositoryId: string) {
    const row = this.#database.prepare(`SELECT setup_command AS command FROM implementations WHERE repository_id = ? ORDER BY rowid DESC LIMIT 1`).get(repositoryId) as { command: string | null } | undefined;
    return row?.command ?? null;
  }

  #read(sql: string, ...values: SQLInputValue[]): StoredImplementation[] {
    return (this.#database.prepare(sql).all(...values) as unknown as Row[]).map(({ request, scope, agent, setupState, setupExitCode, setupOutput, issue, tools, withoutTools, isDropped, ...row }) => ({
      ...row,
      repositoryName: basename(row.repositoryPath) || row.repositoryPath,
      request: JSON.parse(request) as LaunchRequest,
      scope: JSON.parse(scope) as ImplementationScope,
      agent: JSON.parse(agent) as AgentSelection,
      setup: { state: setupState, exitCode: setupExitCode, output: setupOutput },
      issue: issue === null ? null : (JSON.parse(issue) as ImplementationIssue),
      ...(tools !== null && { tools: JSON.parse(tools) as ProjectTools }),
      withoutTools: JSON.parse(withoutTools) as string[],
      isDropped: isDropped === 1,
      completion: this.#completions.view(row.id),
    }));
  }
}

/** Picked one by one, because a window gets no path of a checkout that it could send back. */
export function toView({ id, discussionId, planningDiscussionId, repositoryId, repositoryName, scope, baseRef, base, branch, agent, setupCommand, setup, tools, status, issue, isDropped, targetRef, completion }: StoredImplementation): Implementation {
  return { id, discussionId, planningDiscussionId, repositoryId, repositoryName, scope, baseRef, base, branch, agent, setupCommand, setup, ...(tools && { tools }), status, issue, isDropped, targetRef, completion };
}
