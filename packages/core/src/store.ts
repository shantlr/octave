import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { sidebarWidths, type Discussion, type Entry, type PermissionRequest, type Project, type RequestStatus, type Run, type RunStatus, type WorkspaceSnapshot } from "@octave/contracts";
import { StartupError } from "./errors.ts";
import { migrate, transaction } from "./migrations.ts";

export interface StoredRun extends Run {
  connectionId: string;
  lastSequence: number;
}

const runColumns = `id, discussion_id AS discussionId, submission_id AS submissionId, status`;
const requestColumns = `id, run_id AS runId, discussion_id AS discussionId, title, detail, status`;
const entryColumns = `id, discussion_id AS discussionId, run_id AS runId, role, text`;

/** Entries a window receives per discussion. Older ones stay on disk until history has pages. */
const recentEntryLimit = 200;

/** The only owner of a profile's database. */
export class Store {
  readonly #database: DatabaseSync;

  constructor(path: string, migrations?: readonly string[]) {
    this.#database = open(path);
    try {
      migrate(this.#database, migrations);
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  close() {
    this.#database.close();
  }

  transaction<Result>(work: () => Result): Result {
    return transaction(this.#database, work);
  }

  addProject(project: Project, position: number) {
    this.#run(`INSERT INTO projects (id, name, color, position) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`, project.id, project.name, project.color, position);
  }

  /** Returns false when the discussion already exists. */
  addDiscussion(discussion: Discussion, position: number) {
    const added = this.#run(
      `INSERT INTO discussions (id, title, home_project_id, position) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      discussion.id,
      discussion.title,
      discussion.homeProjectId,
      position,
    );
    if (added === 0) return false;
    for (const projectId of discussion.linkedProjectIds) {
      this.#run(`INSERT INTO discussion_links (discussion_id, project_id) VALUES (?, ?)`, discussion.id, projectId);
    }
    return true;
  }

  hasDiscussion(id: string) {
    return this.#get(`SELECT 1 FROM discussions WHERE id = ?`, id) !== undefined;
  }

  saveDraft(discussionId: string, text: string) {
    this.#run(
      `INSERT INTO drafts (discussion_id, text) VALUES (?, ?) ON CONFLICT (discussion_id) DO UPDATE SET text = excluded.text`,
      discussionId,
      text,
    );
  }

  /** Keeps a draft that changed after the message was sent. */
  clearSubmittedDraft(discussionId: string, submittedText: string) {
    this.#run(`DELETE FROM drafts WHERE discussion_id = ? AND text = ?`, discussionId, submittedText);
  }

  addRun(run: Run, connectionId: string) {
    this.#run(
      `INSERT INTO runs (id, discussion_id, submission_id, connection_id, status) VALUES (?, ?, ?, ?, ?)`,
      run.id,
      run.discussionId,
      run.submissionId,
      connectionId,
      run.status,
    );
  }

  findRun(id: string) {
    return this.#get(`SELECT ${runColumns}, connection_id AS connectionId, last_sequence AS lastSequence FROM runs WHERE id = ?`, id) as StoredRun | undefined;
  }

  findRunBySubmission(submissionId: string) {
    return this.#get(`SELECT ${runColumns} FROM runs WHERE submission_id = ?`, submissionId) as Run | undefined;
  }

  findLiveRun(discussionId: string) {
    return this.#get(`SELECT ${runColumns} FROM runs WHERE discussion_id = ? AND status IN ('streaming', 'waiting')`, discussionId) as Run | undefined;
  }

  liveRuns() {
    return this.#all(`SELECT ${runColumns} FROM runs WHERE status IN ('streaming', 'waiting')`) as Run[];
  }

  setRunStatus(id: string, status: RunStatus) {
    this.#run(`UPDATE runs SET status = ? WHERE id = ?`, status, id);
  }

  setLastSequence(id: string, sequence: number) {
    this.#run(`UPDATE runs SET last_sequence = ? WHERE id = ?`, sequence, id);
  }

  addEntry(entry: Entry) {
    this.#run(
      `INSERT INTO entries (id, discussion_id, run_id, role, text) VALUES (?, ?, ?, ?, ?)`,
      entry.id,
      entry.discussionId,
      entry.runId,
      entry.role,
      entry.text,
    );
  }

  findEntry(id: string) {
    return this.#get(`SELECT ${entryColumns} FROM entries WHERE id = ?`, id) as Entry | undefined;
  }

  // shortcut: rewrites the whole reply for each update. Store chunks once replies come from real agents.
  appendToEntry(id: string, text: string) {
    this.#run(`UPDATE entries SET text = text || ? WHERE id = ?`, text, id);
  }

  addRequest(request: PermissionRequest) {
    this.#run(
      `INSERT INTO permission_requests (id, run_id, discussion_id, title, detail, status) VALUES (?, ?, ?, ?, ?, ?)`,
      request.id,
      request.runId,
      request.discussionId,
      request.title,
      request.detail,
      request.status,
    );
  }

  findRequest(id: string) {
    return this.#get(`SELECT ${requestColumns} FROM permission_requests WHERE id = ?`, id) as PermissionRequest | undefined;
  }

  pendingRequests(runId: string) {
    return this.#all(`SELECT ${requestColumns} FROM permission_requests WHERE run_id = ? AND status = 'pending'`, runId) as PermissionRequest[];
  }

  setRequestStatus(id: string, status: RequestStatus) {
    this.#run(`UPDATE permission_requests SET status = ? WHERE id = ?`, status, id);
  }

  saveSidebarWidth(width: number) {
    this.#run(`INSERT INTO window_settings (only_row, sidebar_width) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET sidebar_width = excluded.sidebar_width`, width);
  }

  snapshot(): Omit<WorkspaceSnapshot, "sequence"> {
    const links = this.#all(`SELECT discussion_id AS discussionId, project_id AS projectId FROM discussion_links`) as { discussionId: string; projectId: string }[];
    const discussions = this.#all(`SELECT id, title, home_project_id AS homeProjectId FROM discussions ORDER BY position`) as Omit<Discussion, "linkedProjectIds">[];
    const drafts = this.#all(`SELECT discussion_id AS discussionId, text FROM drafts`) as { discussionId: string; text: string }[];

    const settings = this.#get(`SELECT sidebar_width AS sidebarWidth FROM window_settings`) as { sidebarWidth: number } | undefined;

    return {
      projects: this.#all(`SELECT id, name, color FROM projects ORDER BY position`) as Project[],
      discussions: discussions.map((discussion) => ({
        ...discussion,
        linkedProjectIds: links.filter((link) => link.discussionId === discussion.id).map((link) => link.projectId),
      })),
      entries: discussions.flatMap(
        ({ id }) =>
          this.#all(
            `SELECT ${entryColumns} FROM (SELECT * FROM entries WHERE discussion_id = ? ORDER BY position DESC LIMIT ?) ORDER BY position`,
            id,
            recentEntryLimit,
          ) as Entry[],
      ),
      runs: this.#all(`SELECT ${runColumns} FROM runs ORDER BY rowid`) as Run[],
      requests: this.#all(`SELECT ${requestColumns} FROM permission_requests ORDER BY rowid`) as PermissionRequest[],
      drafts: Object.fromEntries(drafts.map(({ discussionId, text }) => [discussionId, text])),
      sidebarWidth: settings?.sidebarWidth ?? sidebarWidths.initial,
    };
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    return this.#database.prepare(sql).run(...values).changes;
  }

  #get(sql: string, ...values: SQLInputValue[]): unknown {
    return this.#database.prepare(sql).get(...values);
  }

  #all(sql: string, ...values: SQLInputValue[]): unknown[] {
    // node:sqlite rows have no prototype. Plain objects survive process messages and comparisons.
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row }));
  }
}

function open(path: string) {
  let database: DatabaseSync | undefined;
  try {
    // The wait covers a previous owner that was killed and has not released its lock yet.
    database = new DatabaseSync(path, { timeout: 2000 });
    // The exclusive lock is held until close, so a second writer fails here even if it got past the window lock.
    database.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; BEGIN EXCLUSIVE; COMMIT");
    return database;
  } catch (error) {
    database?.close();
    const code = (error as { errcode?: number }).errcode;
    throw new StartupError(code === 5 || code === 261 ? "database-in-use" : "database-unreadable", error);
  }
}
