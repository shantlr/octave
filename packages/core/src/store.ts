import { type WorkspaceChange, defaultBudget, type OctieRun, cronExpressions, effectiveRunner, nextOctieTime, octieScopes, type Library } from "@octave/contracts";
import { DiscussionLaunches } from "./runners/discussions.ts";
import { TranscriptImages } from "./transcript-images.ts";
import { gitHistory } from "./history-git.ts";
import { historyTools } from "./session-history.ts";
import { goalOfBrief, goalOfScope, openings, searchMessages } from "./project-history.ts";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { attachmentIdsIn, experimentPaneWidths, filePaneWidths, isLive, plainLine, sidebarWidths, type FilePanePart, type AccountProblem, type AgentCatalog, type AgentDefault, type AgentQuota, type AgentSelection, type DecisionRecord, type Discussion, type DiscussionContent, type DiscussionDetails, type Entry, type HistoryPage, type HistoryTopic, type InventoryResult, type ModelRef, type QueueHold, type RunOutage, type RunPause, type PassageComment, type PermissionRequest, type Project, type ProjectAgentOverride, type PromptPlace, type RequestStatus, type Run, type RunFailure, type RunStatus, type RunUsage, type SessionInventory, type Steer, type SubmittedPrompt, type UndeliveredAttachment, type RunnerSetupIssue, type AgentStartError, type UsageScope, type UsageSource, type WorkspaceSnapshot, type WorkspaceView } from "@octave/contracts";
import { BriefStore } from "./brief/store.ts";
import { DesignCommentStore } from "./designs/comment-store.ts";
import { DesignStore } from "./designs/store.ts";
import { isStorageFailure, StartupError } from "./errors.ts";
import { RecentSessionStore } from "./recent-sessions.ts";
import { readCatalog, readQuota, readSidebarOrder } from "./stored.ts";
import { IdeaStore } from "./ideas/store.ts";
import { CleanupStore } from "./cleanup/store.ts";
import { CompletionStore } from "./completion/store.ts";
import { FeatureStore } from "./features/store.ts";
import { ImplementationStore } from "./implementations/store.ts";
import { MemoryStore } from "./memory/capture/store.ts";
import { LifecycleStore } from "./memory/lifecycle/store.ts";
import { migrate, migrations as schema, transaction } from "./migrations.ts";
import { readSnapshot, type RateSnapshot, type RunRates } from "./pricing/rates.ts";
import type { StoredUsage } from "./pricing/usage.ts";
import { ReviewStore } from "./review/store.ts";
import { TurnStore } from "./turns/store.ts";

export interface StoredRun extends Run {
  connectionId: string;
  lastSequence: number;
  sessionId: string | null;
  source: UsageSource | null;
}

/** Every message to a working agent, also those that a window no longer shows. */
export interface StoredSteer extends Omit<Steer, "status"> {
  draft: string;
  status: Steer["status"] | "read";
  readerRunId: string | null;
  resolution: "edit" | "discard" | "resent" | null;
  /** The agent that gets a queued message. */
  selection: AgentSelection | null;
}

export interface RunRef {
  id: string;
  discussionId: string;
  connectionId: string;
}

export interface StoredSession {
  id: string;
  backendId: string;
  providerSessionId: string | null;
}

function excerpt(value?: string) {
  if (value === undefined) return null;
  if (Buffer.byteLength(value) <= 8192) return value;
  return Buffer.from(value).subarray(0, 8189).toString().replace(/�$/, "") + "…";
}

const runColumns = `id, discussion_id AS discussionId, submission_id AS submissionId, status, failure, agent, effective_agent AS effectiveAgent, usage, quick_replies AS repliesJson, background_checks AS checksJson, started_ms AS startedMs, finished_ms AS finishedMs, outage, pause, account_problem AS accountProblemCode, undelivered AS undeliveredJson, runner_setup AS runnerSetupJson, start_error AS startErrorJson, activity_count AS actionCount`;
const liveStatuses = `('streaming', 'waiting', 'stopping')`;
const requestColumns = `id, after_entry_id AS afterEntryId, run_id AS runId, discussion_id AS discussionId, title, detail, status, session_approval AS sessionApproval, outside_sandbox AS outsideSandbox`;

type RequestRow = Omit<PermissionRequest, "outsideSandbox"> & { outsideSandbox: number };

function toRequest({ outsideSandbox, ...row }: RequestRow): PermissionRequest {
  return { ...row, ...(outsideSandbox === 1 && { outsideSandbox: true }) };
}
const entryColumns = `id, discussion_id AS discussionId, run_id AS runId, role,
  text || coalesce((SELECT group_concat(chunk.text, '' ORDER BY chunk.position) FROM entry_chunks AS chunk WHERE chunk.entry_id = entries.id), '') AS text`;

const discussionColumns = `octie AS octieJson, id, title, title_is_provisional AS isTitleProvisional, home_project_id AS homeProjectId, closed_at AS closedAt, agent, note, focus AS focusJson, question_notes AS notesJson,
  (SELECT runner FROM discussion_runners WHERE discussion=discussions.id) AS runnerId`;
const decisionColumns = `id, discussion_id AS discussionId, source_entry_id AS sourceEntryId, text, rationale, status`;

const commentColumns = `id, discussion_id AS discussionId, entry_id AS entryId, start_offset AS start, end_offset AS "end", quote, place, places, text, is_question AS isQuestion`;
type CommentRow = Omit<PassageComment, "isQuestion"> & { isQuestion: number };
const readComment = ({ isQuestion, ...comment }: CommentRow): PassageComment => ({ ...comment, ...(isQuestion && { isQuestion: true as const }) });

const steerColumns = `id, discussion_id AS discussionId, run_id AS runId, text, status, hold, undelivered`;
const atPlace = `project_id = ? AND type = ? AND discussion_id IS ?`;
const placeOf = (place: PromptPlace) => [place.projectId, place.type, place.type === "quick-fix" ? place.discussionId : null] as const;

/** Comments that belong to the draft of their discussion. */
const inDraft = `run_id IS NULL AND steer_id IS NULL`;

/** In `application_id`, from the first change of a start until everything was taken up again. It survives a crash in between. */
const unfinishedStart = 0x4f637374;

/** A window receives this many runs per open discussion, and as many again for each step back. */
export const historyPageSize = 30;

/** The only owner of a profile's database. */
export class Store {
  readonly #database: DatabaseSync;
  readonly #replies = new Map<string, number>();
  readonly images: TranscriptImages;
  readonly launches: DiscussionLaunches;
  readonly recent: RecentSessionStore;
  readonly briefs: BriefStore;
  readonly ideas: IdeaStore;
  readonly designs: DesignStore;
  readonly designComments: DesignCommentStore;
  readonly review: ReviewStore;
  readonly implementations: ImplementationStore;
  readonly features: FeatureStore;
  readonly turns: TurnStore;
  readonly memory: MemoryStore;
  readonly lifecycle: LifecycleStore;
  readonly completions: CompletionStore;
  readonly cleanup: CleanupStore;

  /** `onStep` hears of each part of a long opening. */
  constructor(path: string, migrations: readonly string[] = schema, backupBeforeMigration = false, onStep: () => void = () => {}, worker = false) {
    this.#database = open(path,worker);
    try {
      onStep();
      const version = this.#pragma("user_version");
      if (worker && (version !== schema.length || this.#pragma("application_id") !== 0)) throw new Error("Profile unavailable");
      const isUpgrade = version > 0 && version < migrations.length;
      // Building on damage would spread it, so it is looked for before anything changes.
      if (isUpgrade || this.#pragma("application_id") === unfinishedStart) {
        this.#verifyIntegrity();
        onStep();
      }
      if (isUpgrade && backupBeforeMigration) {
        // Snapshot through SQLite under our exclusive lock so committed WAL pages are included.
        try {
          this.#database.prepare("VACUUM INTO ?").run(path + ".v" + version + "-" + Date.now() + ".bak");
        } catch (error) {
          throw new StartupError("migration-failed", error);
        }
        onStep();
      }
      if (!worker) migrate(this.#database, migrations, onStep);
    } catch (error) {
      this.#database.close();
      throw error;
    }
    this.images = new TranscriptImages(this.#database, path);
    this.launches = new DiscussionLaunches(this.#database);
    this.recent = new RecentSessionStore(this.#database);
    this.briefs = new BriefStore(this.#database);
    this.ideas = new IdeaStore(this.#database);
    this.designs = new DesignStore(this.#database);
    this.designComments = new DesignCommentStore(this.#database);
    this.cleanup = new CleanupStore(this.#database);
    this.completions = new CompletionStore(this.#database);
    this.review = new ReviewStore(this.#database, this.completions);
    this.implementations = new ImplementationStore(this.#database, this.completions);
    this.features = new FeatureStore(this.#database);
    this.turns = new TurnStore(this.#database);
    this.memory = new MemoryStore(this.#database);
    this.lifecycle = new LifecycleStore(this.memory);
  }

  close() {
    this.#database.close();
  }

  #pragma(name: "user_version" | "application_id") {
    return Number(this.#database.prepare(`PRAGMA ${name}`).get()?.[name]);
  }

  #verifyIntegrity() {
    let result: unknown;
    try {
      result = this.#database.prepare("PRAGMA quick_check(1)").get()?.["quick_check"];
    } catch (error) {
      throw new StartupError("database-damaged", error);
    }
    if (result !== "ok") throw new StartupError("database-damaged");
  }

  /** From here on, a start that is cut off makes the next one check the database first. */
  beginStart() {
    this.#requireAccess(() => this.#database.exec(`PRAGMA application_id = ${unfinishedStart}`));
  }

  finishStart() {
    this.#requireAccess(() => this.#database.exec("PRAGMA application_id = 0"));
  }

  /** Throws unless the shared storage can still be read and written. For after a failure that seemed to concern one record only. */
  verifyAccess() {
    // Always writes a page, also when the value stays.
    this.#requireAccess(() => this.transaction(() => this.#database.exec(`SELECT count(*) FROM runs; PRAGMA application_id = ${this.#pragma("application_id")}`)));
  }

  #requireAccess(work: () => void) {
    try {
      work();
    } catch (error) {
      throw new StartupError("storage-unavailable", error);
    }
  }

  transaction<Result>(work: () => Result): Result {
    return transaction(this.#database, work);
  }

  /** Without a position, a new record goes to the end. */
  addProject({ id, name, color, agentOverride }: Project, position?: number) {
    this.#run(
      `INSERT INTO projects (id, name, color, agent_override, position) VALUES (?, ?, ?, ?, coalesce(?, (SELECT coalesce(max(position), -1) + 1 FROM projects))) ON CONFLICT (id) DO NOTHING`,
      id,
      name,
      color,
      toJson(agentOverride),
      position ?? null,
    );
  }

  findProject(id: string) {
    return this.#projects(`WHERE id = ?`, id)[0];
  }

  projects() {
    return this.#projects();
  }

  /** Projects that the list misses keep their order and follow. Returns the order of all of them. */
  orderProjects(ids: string[]) {
    const known = this.#projects().map(({ id }) => id);
    const order = [...ids.filter((id) => known.includes(id)), ...known.filter((id) => !ids.includes(id))];
    order.forEach((id, position) => this.#run(`UPDATE projects SET position = ? WHERE id = ?`, position, id));
    return order;
  }

  setProjectPermissions(id: string, auto: boolean) {
    this.#run(`UPDATE projects SET auto_permissions = ? WHERE id = ?`, Number(auto), id);
  }

  updateProject({ id, name, color, agentOverride, setupCommand }: Project) {
    this.#run(`UPDATE projects SET name = ?, color = ?, agent_override = ?, setup_command = COALESCE(?, setup_command) WHERE id = ?`, name, color, toJson(agentOverride), setupCommand ?? null, id);
  }

  createDiscussion(discussion: Discussion, placement: "first" | "last" = "first") {
    this.addDiscussion(discussion, { position: placement });
    return { type: "discussion.changed", discussion, placement } as const;
  }

  /** Returns false when the discussion already exists. */
  addDiscussion(discussion: Discussion, { position = "first" }: { position?: number | "first" | "last" } = {}) {
    const next = position === "first" ? "coalesce(min(position), 0) - 1" : "coalesce(max(position), -1) + 1";
    const added = this.#run(
      `INSERT INTO discussions (id, title, home_project_id, title_is_provisional, position) VALUES (?, ?, ?, ?, coalesce(?, (SELECT ${next} FROM discussions))) ON CONFLICT (id) DO NOTHING`,
      discussion.id,
      discussion.title,
      discussion.homeProjectId,
      Number(discussion.isTitleProvisional),
      typeof position === "number" ? position : null,
    );
    if (added === 0) return false;
    if (discussion.focus && discussion.agent) this.setDiscussionAgent(discussion.id, discussion.agent);
    if (discussion.focus) this.#run("UPDATE discussions SET focus=? WHERE id=?", JSON.stringify(discussion.focus), discussion.id);
    this.setLinks(discussion.id, discussion.linkedProjectIds, discussion.researchProjectIds);
    return true;
  }

  focused(mainId: string) {
    return this.#discussions("WHERE focus IS NOT NULL").filter(item => item.focus?.mainId === mainId);
  }

  storageDiscussions() {
    return this.#all("SELECT id, home_project_id AS homeProjectId, closed_at AS closedAt FROM discussions") as Pick<Discussion, "id" | "homeProjectId" | "closedAt">[];
  }

  archiveDigest(id: string) {
    return (this.#get("SELECT digest FROM discussion_archives WHERE discussion = ?", id) as { digest: string } | undefined)?.digest;
  }

  clearArchive(id: string) {
    this.#run("DELETE FROM discussion_archives WHERE discussion = ?", id);
  }

  recordArchive(id: string, digest: string) {
    this.#run("INSERT OR REPLACE INTO discussion_archives VALUES (?, ?)", id, digest);
  }

  findDiscussion(id: string) {
    return this.#discussions(`WHERE id = ?`, id)[0];
  }

  researchRoots(discussionId: string): string[] {
    const discussion = this.findDiscussion(discussionId);
    if (!discussion) return [];
    const implementation = this.implementations.findByDiscussion(discussionId);
    if (implementation) return implementation.path ? [implementation.path] : [];
    return this.discussionResearch(discussion).researchRoots;
  }

  discussionResearch(discussion: Discussion) {
    const worktrees = discussion.octie && !discussion.runnerId ? this.implementations.snapshot() : [];
    const paths = (id: string) => this.review.repositories(id).flatMap(repo => [repo.path,
      ...worktrees.flatMap(work=>work.repositoryId===repo.id && !work.isDropped && !this.launches.runnerOf(work.discussionId) ? this.implementations.findByDiscussion(work.discussionId)?.path ?? [] : [])]);
    const home = new Set(paths(discussion.homeProjectId));
    const researchRoots = [...new Set([...home, ...(discussion.researchProjectIds ?? []).flatMap(paths)])];
    return { researchRoots, homeRootCount: home.size };
  }

  hasDiscussion(id: string) {
    return this.#get(`SELECT 1 FROM discussions WHERE id = ?`, id) !== undefined;
  }

  setLinks(discussionId: string, projectIds: string[], researchProjectIds: string[] = []) {
    this.#run(`DELETE FROM discussion_links WHERE discussion_id = ?`, discussionId);
    for (const projectId of projectIds) this.#run(`INSERT INTO discussion_links (discussion_id, project_id, research) VALUES (?, ?, ?)`, discussionId, projectId, Number(researchProjectIds.includes(projectId)));
  }

  startTitle(id: string, title: string) {
    this.#run(`UPDATE discussions SET title = ?, title_is_provisional = 0, agent_title = 'first' WHERE id = ? AND title_is_provisional = 1`, title, id);
  }

  canRefineTitle(id: string) {
    return this.#get(`SELECT 1 FROM discussions WHERE id = ? AND agent_title = 'refine'`, id) !== undefined;
  }

  applyTitle(id: string, mode: "first" | "refine", title: string, tentative: boolean) {
    return this.#run(`UPDATE discussions SET title = ?, agent_title = ? WHERE id = ? AND agent_title = ?`, title, mode === "first" && tentative ? "refine" : null, id, mode) > 0;
  }

  renameDiscussion(id: string, title: string) {
    this.#run(`UPDATE discussions SET title = ?, title_is_provisional = 0, agent_title = NULL WHERE id = ?`, title, id);
  }

  setNote(id: string, note: string) {
    this.#run(`UPDATE discussions SET note = ? WHERE id = ?`, note || null, id);
  }

  finishThread(discussion: Discussion, submissionId: string) {
    const summary = this.history(discussion.id, null).entries.findLast(entry => entry.role === "agent")?.text.slice(-1600) ?? "";
    this.#run("UPDATE discussions SET focus=? WHERE id=?", JSON.stringify({ ...discussion.focus, finished: { submissionId, summary } }), discussion.id);
  }

  setClosedAt(id: string, closedAt: string | null) {
    this.#run(`UPDATE discussions SET closed_at = ? WHERE id = ?`, closedAt, id);
  }

  setDiscussionAgent(id: string, agent: AgentSelection | null) {
    this.#run(`UPDATE discussions SET agent = ? WHERE id = ?`, toJson(agent), id);
  }

  saveDecision({ id, discussionId, sourceEntryId, text, rationale, status }: DecisionRecord) {
    this.#run(
      `INSERT INTO decisions (id, discussion_id, source_entry_id, text, rationale, status) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET text = excluded.text, rationale = excluded.rationale, status = excluded.status`,
      id,
      discussionId,
      sourceEntryId,
      text,
      rationale,
      status,
    );
  }

  findDecision(id: string) {
    return this.#get(`SELECT ${decisionColumns} FROM decisions WHERE id = ?`, id) as DecisionRecord | undefined;
  }

  /** Only the note changes later, never the passage. */
  saveComment({ id, discussionId, entryId, start, end, quote, place, places, text, isQuestion }: PassageComment) {
    this.#run(
      `INSERT INTO passage_comments (id, discussion_id, entry_id, start_offset, end_offset, quote, place, places, text, is_question) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET text = excluded.text`,
      id,
      discussionId,
      entryId,
      start,
      end,
      quote,
      place,
      places,
      text,
      isQuestion ? 1 : 0,
    );
  }

  /** Brings the waiting comments on a question to its open thread, or to Main without one. Returns those that moved. */
  moveQuestionComments(mainId: string, question: string) {
    const threads = this.focused(mainId).filter(({ focus }) => focus!.question === question);
    const target = threads.find(({ closedAt }) => closedAt === null)?.id ?? mainId;
    const rows = this.#all(
      `UPDATE passage_comments SET discussion_id = ? WHERE is_question = 1 AND quote = ? AND discussion_id <> ? AND ${inDraft} AND discussion_id IN (SELECT value FROM json_each(?)) RETURNING ${commentColumns}`,
      target, question, target, JSON.stringify([mainId, ...threads.map(({ id }) => id)]),
    );
    return (rows as CommentRow[]).map(readComment);
  }

  findComment(id: string) {
    const row = this.#get(`SELECT ${commentColumns}, ${inDraft} AS isInDraft FROM passage_comments WHERE id = ?`, id) as (CommentRow & { isInDraft: number }) | undefined;
    if (!row) return undefined;
    const { isInDraft, ...comment } = row;
    return { comment: readComment(comment), isSent: isInDraft === 0 };
  }

  /** Returns how many there were. A sent comment stays. */
  removeComment(discussionId: string, id: string) {
    return this.#run(`DELETE FROM passage_comments WHERE id = ? AND discussion_id = ? AND ${inDraft}`, id, discussionId);
  }

  /** Keeps their passages with the run, and takes them out of the draft. Returns the IDs of those that were in it. */
  markCommentsSent(discussionId: string, ids: string[], runId: string) {
    const rows = this.#all(`UPDATE passage_comments SET run_id = ? WHERE discussion_id = ? AND ${inDraft} AND id IN (SELECT value FROM json_each(?)) RETURNING id`, runId, discussionId, JSON.stringify(ids)) as { id: string }[];
    return [...rows.map(({ id }) => id), ...this.designComments.markSent(discussionId, ids, runId), ...this.review.markSent(discussionId, ids, runId)];
  }

  /** Keeps the comments with the message instead of the draft. Returns the IDs of those that were in it. */
  addSteer({ id, discussionId, runId, text, status }: Steer, draft: string, commentIds: string[], selection: AgentSelection | null = null) {
    this.#run(`INSERT INTO steers (id, discussion_id, run_id, text, draft, status, selection) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, discussionId, runId, text, draft, status, selection && JSON.stringify(selection));
    const rows = this.#all(`UPDATE passage_comments SET steer_id = ? WHERE discussion_id = ? AND ${inDraft} AND id IN (SELECT value FROM json_each(?)) RETURNING id`, id, discussionId, JSON.stringify(commentIds)) as { id: string }[];
    return [...rows.map((row) => row.id), ...this.designComments.giveToSteer(discussionId, commentIds, id), ...this.review.giveToSteer(discussionId, commentIds, id)];
  }

  findSteer(id: string) {
    const row = this.#get(`SELECT ${steerColumns}, draft, reader_run_id AS readerRunId, resolution, selection FROM steers WHERE id = ?`, id) as (Omit<StoredSteer, "selection" | keyof SteerParts> & SteerParts & { selection: string | null }) | undefined;
    return row && { ...readSteer(row), selection: parseJson<AgentSelection>(row.selection) };
  }

  /** Oldest first. */
  queuedSteers(discussionId: string) {
    return (this.#all(`SELECT ${steerColumns} FROM steers WHERE status = 'queued' AND resolution IS NULL AND discussion_id = ? ORDER BY rowid`, discussionId) as SteerRow[]).map(readSteer);
  }

  discussionsWithQueue() {
    return (this.#all(`SELECT DISTINCT discussion_id AS id FROM steers WHERE status = 'queued' AND resolution IS NULL`) as { id: string }[]).map(({ id }) => id);
  }

  /** Whether the person still has to say what happens to a message that may have been read. */
  hasUncertainSteer(discussionId: string) {
    return this.#get(`SELECT 1 FROM steers WHERE status = 'uncertain' AND resolution IS NULL AND discussion_id = ?`, discussionId) !== undefined;
  }

  setSteerHold(id: string, hold: QueueHold | null) {
    this.#run(`UPDATE steers SET hold = ? WHERE id = ?`, hold, id);
  }

  /** Oldest first, of one discussion or of all. */
  pendingSteers(discussionId?: string) {
    return (this.#all(`SELECT ${steerColumns} FROM steers WHERE status = 'pending' AND discussion_id = coalesce(?, discussion_id) ORDER BY rowid`, discussionId ?? null) as SteerRow[]).map(readSteer);
  }

  setSteerStatus(id: string, status: "returned" | "uncertain", undelivered?: UndeliveredAttachment) {
    this.#run(`UPDATE steers SET status = ?, undelivered = ? WHERE id = ?`, status, undelivered ? JSON.stringify(undelivered) : null, id);
  }

  /** Its comments now belong to the run that read them. */
  setSteerRead(id: string, runId: string) {
    this.#run(`UPDATE steers SET status = 'read', reader_run_id = ? WHERE id = ?`, runId, id);
    this.#run(`UPDATE passage_comments SET run_id = ? WHERE steer_id = ?`, runId, id);
    this.designComments.setSteerRead(id, runId);
    this.review.setSteerRead(id, runId);
  }

  resolveSteer(id: string, resolution: NonNullable<StoredSteer["resolution"]>) {
    this.#run(`UPDATE steers SET resolution = ? WHERE id = ?`, resolution, id);
  }

  /** Puts the comments of a message that was not read back into the draft. Those on code have `review.releaseComments`, those on mockups `designComments.release`. */
  releaseComments(steerId: string) {
    return (this.#all(`UPDATE passage_comments SET steer_id = NULL WHERE steer_id = ? AND run_id IS NULL RETURNING ${commentColumns}`, steerId) as CommentRow[]).map(readComment);
  }

  /** Include history outside the window, pending steering and goals awaiting a checkout. Also removed ideas, which lose their files only when nobody can bring them back. */
  referencedAttachments() {
    const ids = new Set<string>();
    const rows = this.#all(`
      SELECT text FROM drafts WHERE instr(text, '.octave/attachments/')
      UNION ALL SELECT text FROM prompt_drafts WHERE instr(text, '.octave/attachments/')
      UNION ALL SELECT text FROM entries WHERE role = 'user' AND instr(text, '.octave/attachments/')
      UNION ALL SELECT text FROM steers WHERE resolution IS NULL AND instr(text, '.octave/attachments/')
      UNION ALL SELECT scope FROM implementations WHERE instr(scope, '.octave/attachments/')
      UNION ALL SELECT text FROM ideas WHERE instr(text, '.octave/attachments/')
    `) as { text: string }[];
    for (const { text } of rows) {
      for (const id of attachmentIdsIn(text)) ids.add(id);
    }
    return ids;
  }

  saveDraft(discussionId: string, text: string) {
    if (text === "") return void this.#run(`DELETE FROM drafts WHERE discussion_id = ?`, discussionId);
    this.#run(
      `INSERT INTO drafts (discussion_id, text) VALUES (?, ?) ON CONFLICT (discussion_id) DO UPDATE SET text = excluded.text`,
      discussionId,
      text,
    );
  }

  draft(discussionId: string) {
    return (this.#get(`SELECT text FROM drafts WHERE discussion_id = ?`, discussionId) as { text: string } | undefined)?.text ?? "";
  }

  /** Keeps a draft that changed after the message was sent. */
  clearSubmittedDraft(discussionId: string, submittedText: string) {
    this.#run(`DELETE FROM drafts WHERE discussion_id = ? AND text = ?`, discussionId, submittedText);
  }

  prompt(place: PromptPlace) {
    return (this.#get(`SELECT text FROM prompt_drafts WHERE ${atPlace}`, ...placeOf(place)) as { text: string } | undefined)?.text ?? "";
  }

  savePrompt(place: PromptPlace, text: string) {
    if (text === "") return void this.#run(`DELETE FROM prompt_drafts WHERE ${atPlace}`, ...placeOf(place));
    this.#run(
      `INSERT INTO prompt_drafts (project_id, type, discussion_id, text) VALUES (?, ?, ?, ?)
       ON CONFLICT (project_id, type, ifnull(discussion_id, '')) DO UPDATE SET text = excluded.text`,
      ...placeOf(place),
      text,
    );
  }

  /** Keeps what was written there after the prompt was submitted. */
  clearSubmittedPrompt({ place, text }: SubmittedPrompt) {
    this.#run(`DELETE FROM prompt_drafts WHERE ${atPlace} AND text = ?`, ...placeOf(place), text);
  }

  addRun(run: Run, details: { contextPrefix?: string; connectionId: string; sessionId: string | null; origin: "user" | "scenario" }) {
    this.#run(
      `INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, origin, session_id, agent, started_ms, recorded, context_prefix) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      run.id,
      run.discussionId,
      run.submissionId,
      details.connectionId,
      run.status,
      details.origin,
      details.sessionId,
      JSON.stringify(run.agent),
      run.timing?.started ?? Date.now(),
      details.contextPrefix ?? null,
    );
  }

  recordRunEvent(runId: string, kind: string, detail: object) {
    this.#run("INSERT INTO run_events(run_id,kind,detail) VALUES(?,?,?)", runId, kind, JSON.stringify(detail));
  }

  findRun(id: string) {
    const row = this.#get(`SELECT ${runColumns}, connection_id AS connectionId, last_sequence AS lastSequence, session_id AS sessionId, source FROM runs WHERE id = ?`, id);
    return row === undefined ? undefined : (readRun(row) as StoredRun);
  }

  findRunBySubmission(submissionId: string) {
    const row = this.#get(`SELECT ${runColumns} FROM runs WHERE submission_id = ?`, submissionId);
    return row === undefined ? undefined : readRun(row);
  }

  hasLiveRun(discussionId: string) {
    return this.#get(`SELECT 1 FROM runs WHERE discussion_id = ? AND status IN ${liveStatuses}`, discussionId) !== undefined;
  }

  hasLiveRuns() {
    return this.#get(`SELECT 1 FROM runs WHERE status IN ${liveStatuses}`) !== undefined;
  }

  /** Only what a run is found by, so a damaged one does not hide the others. */
  liveRunRefs() {
    return this.#all(`SELECT id, discussion_id AS discussionId, connection_id AS connectionId FROM runs WHERE status IN ${liveStatuses} ORDER BY rowid`) as RunRef[];
  }

  runRef(id: string) {
    return this.#get(`SELECT id, discussion_id AS discussionId, connection_id AS connectionId FROM runs WHERE id = ?`, id) as RunRef | undefined;
  }

  /** For a run whose record cannot be read. Everything else in it stays as it is. */
  endUnreadableRun(id: string) {
    this.#run(`UPDATE runs SET status = 'interrupted', finished_ms = ? WHERE id = ? AND status IN ${liveStatuses}`, Date.now(), id);
  }

  setRunStatus(id: string, status: RunStatus, failure: RunFailure | null = null) {
    if (status === "completed") {
      // The completed transcript only needs the count. Background output is now in the corresponding action.
      this.#run(`UPDATE runs SET status = ?, failure = ?, finished_ms = ?, background_checks = CASE WHEN EXISTS (SELECT 1 FROM run_activity WHERE run_id = runs.id) THEN NULL ELSE background_checks END,
        activity_count = (SELECT count(*) FROM run_activity WHERE run_id = ?) WHERE id = ?`, status, failure, Date.now(), id, id);
    } else {
      this.#run(`UPDATE runs SET status = ?, failure = ?, finished_ms = ? WHERE id = ?`, status, failure, isLive(status) ? null : Date.now(), id);
    }
  }

  setOutage(id: string, outage: RunOutage | null) {
    this.#run(`UPDATE runs SET outage = ? WHERE id = ?`, outage && JSON.stringify(outage), id);
  }

  setAccountProblem(id: string, problem: AccountProblem) {
    this.#run(`UPDATE runs SET account_problem = ? WHERE id = ?`, problem, id);
  }

  setUndelivered(id: string, attachment: UndeliveredAttachment) {
    this.#run(`UPDATE runs SET undelivered = ? WHERE id = ?`, JSON.stringify(attachment), id);
  }

  setRunnerSetup(id: string, issue: RunnerSetupIssue) {
    this.#run(`UPDATE runs SET runner_setup = ? WHERE id = ?`, JSON.stringify(issue), id);
  }

  setStartError(id: string, error: AgentStartError) {
    this.#run(`UPDATE runs SET start_error = ? WHERE id = ?`, JSON.stringify(error), id);
  }

  setPause(id: string, pause: RunPause) {
    this.#run(`UPDATE runs SET pause = ? WHERE id = ?`, JSON.stringify(pause), id);
  }

  latestRunId(discussionId: string) {
    return (this.#get(`SELECT id FROM runs WHERE discussion_id = ? ORDER BY rowid DESC LIMIT 1`, discussionId) as { id: string } | undefined)?.id;
  }

  setEffectiveAgent(id: string, agent: AgentSelection) {
    this.#run(`UPDATE runs SET effective_agent = ? WHERE id = ?`, JSON.stringify(agent), id);
  }

  setRunSource(id: string, source: UsageSource) {
    this.#run(`UPDATE runs SET source = ? WHERE id = ?`, source, id);
  }

  setQuickReplies(id: string, labels: string[]) {
    this.#run("UPDATE runs SET quick_replies = ? WHERE id = ?", JSON.stringify(labels), id);
  }

  recordActivity(runId: string, item: NonNullable<Run["activity"]>[number], detail: string,
    tool: string, input: string | undefined, output: string | undefined, at = Date.now()) {
    this.#run(`INSERT INTO run_activity (run_id, call_id, title, status, detail, tool, input, output, started_ms, ended_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id, call_id) DO UPDATE SET title=excluded.title, status=excluded.status, detail=excluded.detail,
        tool=excluded.tool, input=coalesce(excluded.input,run_activity.input), output=coalesce(excluded.output,run_activity.output),
        ended_ms=excluded.ended_ms`, runId, item.id, item.title, item.status, excerpt(detail), tool,
      excerpt(input), excerpt(output), at, item.status === "running" ? null : at);
  }

  listActivity(runId: string) {
    return this.#all("SELECT CAST(id AS TEXT) AS id, title, status FROM run_activity WHERE run_id = ? ORDER BY run_activity.id", runId) as NonNullable<Run["activity"]>;
  }

  activityDetail(runId: string, actionId: string) {
    const row = this.#get("SELECT detail FROM run_activity WHERE run_id = ? AND id = ?", runId, actionId) as { detail: string } | undefined;
    return row?.detail ?? null;
  }

  setChecks(id: string, checks: NonNullable<Run["checks"]>) {
    this.#run("UPDATE runs SET background_checks = ? WHERE id = ?", JSON.stringify(checks), id);
  }

  /** A later report replaces the earlier one, because each has the whole run. */
  setRunUsage(id: string, usage: RunUsage, rates: RunRates | null) {
    this.#run(`UPDATE runs SET usage = ?, rates = ? WHERE id = ?`, JSON.stringify(usage), toJson(rates), id);
  }

  /** Each finished run once, however many projects its discussion is linked to. */
  usageRecords(scope: UsageScope | { runId: string }): StoredUsage[] {
    const [where, value] =
      scope === "everything" ? ["1 = 1"]
      : "discussionId" in scope ? ["discussion_id = ?", scope.discussionId]
      : "projectId" in scope ? ["discussion_id IN (SELECT id FROM discussions WHERE home_project_id = ?1 UNION SELECT discussion_id FROM discussion_links WHERE project_id = ?1)", scope.projectId]
      : ["discussion_id = (SELECT discussion_id FROM runs WHERE id = ?)", scope.runId];
    const rows = this.#all(
      `SELECT discussion_id AS discussionId, started_ms AS startedMs, id AS runId, json_extract(agent, '$.backendId') AS backendId, status, source, usage, rates,
         CASE WHEN session_id IS NOT NULL THEN row_number() OVER session END AS turnInSession,
         coalesce(connection_id = lag(connection_id) OVER session, 0) AS isFollowUp,
         CASE WHEN session_id IS NOT NULL AND lag(json_extract(usage, '$.costUsd')) OVER session = max(json_extract(usage, '$.costUsd')) OVER earlier
           THEN lag(json_extract(usage, '$.costUsd')) OVER session END AS previousQuoteUsd
       FROM runs WHERE ${where}
       WINDOW session AS (PARTITION BY session_id ORDER BY rowid), earlier AS (PARTITION BY session_id ORDER BY rowid ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
       ORDER BY rowid`,
      ...(value === undefined ? [] : [value]),
    ) as (Omit<StoredUsage, "usage" | "rates" | "isFollowUp"> & { isFollowUp: number; status: RunStatus; usage: string | null; rates: string | null })[];
    return rows
      .filter(({ runId, status }) => (typeof scope === "object" && "runId" in scope ? runId === scope.runId : !isLive(status)))
      .map(({ status: _, usage, rates, isFollowUp, ...row }) => ({ ...row, isFollowUp: isFollowUp === 1, usage: readUsage(usage), rates: parseJson<RunRates>(rates) }));
  }

  cachedRates(): RateSnapshot | undefined {
    const row = this.#get(`SELECT content FROM rate_cache`) as { content: string } | undefined;
    try {
      return row && readSnapshot(JSON.parse(row.content));
    } catch {
      // Prices can be read again, so a damaged copy is no reason to stop.
      return undefined;
    }
  }

  saveRates(snapshot: RateSnapshot) {
    this.#run(`INSERT INTO rate_cache (only_row, content) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET content = excluded.content`, JSON.stringify(snapshot));
  }

  setLastSequence(id: string, sequence: number) {
    this.#run(`UPDATE runs SET last_sequence = ? WHERE id = ?`, sequence, id);
  }

  codexRuns(discussionId: string) {
    return this.#all(
      `SELECT s.provider_session_id AS sessionId, r.id AS runId, r.started_ms AS started, r.finished_ms AS finished
       FROM runs r JOIN agent_sessions s ON r.session_id = s.id
       WHERE r.discussion_id = ? AND s.backend_id = 'codex' AND s.provider_session_id IS NOT NULL
         AND s.provider_session_id NOT LIKE 'remote:%'`,
      discussionId,
    ) as { sessionId: string; runId: string; started: number | null; finished: number | null }[];
  }

  /** The session of the latest run, whichever backend it used. */
  latestSession(discussionId: string) {
    return this.#get(
      `SELECT agent_sessions.id, backend_id AS backendId, provider_session_id AS providerSessionId
       FROM runs JOIN agent_sessions ON agent_sessions.id = runs.session_id
       WHERE runs.rowid = (SELECT max(rowid) FROM runs WHERE discussion_id = ?)`,
      discussionId,
    ) as StoredSession | undefined;
  }

  addSession(id: string, discussionId: string, backendId: string) {
    this.#run(`INSERT INTO agent_sessions (id, discussion_id, backend_id) VALUES (?, ?, ?)`, id, discussionId, backendId);
  }

  setInventory(sessionId: string, inventory: SessionInventory) {
    this.#run(`UPDATE agent_sessions SET inventory = ? WHERE id = ?`, JSON.stringify(inventory), sessionId);
  }

  /** A session without a provider's ID can only be continued by the run that is starting it. */
  inventory(discussionId: string, backendId: string): Exclude<InventoryResult, { status: "rejected" }> {
    const session = this.latestSession(discussionId);
    const isLive = this.hasLiveRun(discussionId);
    // The next message to another agent starts a session of its own.
    if (session?.backendId !== backendId || (session.providerSessionId === null && !isLive)) return { status: "not-started" };
    const { inventory } = this.#get(`SELECT inventory FROM agent_sessions WHERE id = ?`, session.id) as { inventory: string | null };
    if (inventory !== null) return { status: "loaded", inventory: JSON.parse(inventory) as SessionInventory };
    return { status: isLive ? "starting" : "unrecorded" };
  }

  hasProviderSession(id: string) {
    return this.#get(`SELECT 1 FROM agent_sessions WHERE id = ? AND provider_session_id IS NOT NULL`, id) !== undefined;
  }

  setProviderSession(id: string, providerSessionId: string | null) {
    this.#run(`UPDATE agent_sessions SET provider_session_id = ? WHERE id = ?`, providerSessionId, id);
  }

  /** What a new session can be told about a discussion. Drafts, unsent comments and other discussions are never read. */
  handoffRecords(discussionId: string) {
    return {
      decisions: this.#all(`SELECT ${decisionColumns} FROM decisions WHERE discussion_id = ? ORDER BY rowid`, discussionId) as DecisionRecord[],
      entries: this.#all(`SELECT ${entryColumns} FROM entries WHERE discussion_id = ? ORDER BY position`, discussionId) as Entry[],
    };
  }

  imageCandidates(id: string, runId?: string) {
    return this.#all(`SELECT id, text FROM entries WHERE discussion_id = ? AND role = 'agent'
      AND (? IS NULL OR run_id = ?) AND (instr(text, '.') > 0 OR instr(text, '![') > 0)`, id, runId ?? null, runId ?? null) as Pick<Entry, "id" | "text">[];
  }

  addEntry(entry: Entry) {
    this.#run(
      `INSERT INTO entries (id, discussion_id, run_id, transport_role, text) VALUES (?, ?, ?, ?, ?)`,
      entry.id,
      entry.discussionId,
      entry.runId,
      entry.role === "peer" ? "user" : entry.role,
      entry.text,
    );
  }

  findEntry(id: string) {
    return this.#get(`SELECT ${entryColumns} FROM entries WHERE id = ?`, id) as Entry | undefined;
  }

  /** Written as its own row, so a long reply is not rewritten for each update. */
  appendToEntry(id: string, text: string) {
    this.#run(`INSERT INTO entry_chunks (entry_id, text) VALUES (?, ?)`, id, text);
  }

  /** Joins the chunks once the reply has stopped growing. */
  finishEntry(id: string) {
    const entry = this.findEntry(id);
    if (!entry) return;
    this.#run(`UPDATE entries SET text = ? WHERE id = ?`, entry.text, id);
    this.#run(`DELETE FROM entry_chunks WHERE entry_id = ?`, id);
  }

  /** A reply is in several parts when messages were read in between. */
  replyIds(runId: string) {
    return (this.#all(`SELECT id FROM entries WHERE run_id = ? AND role = 'agent' ORDER BY position`, runId) as { id: string }[]).map(({ id }) => id);
  }

  lastEntryId(runId: string) {
    return (this.#get(`SELECT id FROM entries WHERE run_id = ? ORDER BY position DESC LIMIT 1`, runId) as { id: string }).id;
  }

  addRequest(request: PermissionRequest, callId?: string) {
    this.#run(
      `INSERT INTO permission_requests (id, run_id, discussion_id, title, detail, status, session_approval, after_entry_id, outside_sandbox, call_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      request.id,
      request.runId,
      request.discussionId,
      request.title,
      request.detail,
      request.status,
      request.sessionApproval ?? null,
      request.afterEntryId ?? null,
      request.outsideSandbox ? 1 : 0, callId ?? null,
    );
  }

  findRequest(id: string) {
    const row = this.#get(`SELECT ${requestColumns} FROM permission_requests WHERE id = ?`, id);
    return row === undefined ? undefined : toRequest(row as RequestRow);
  }

  pendingRequests(runId: string) {
    return (this.#all(`SELECT ${requestColumns} FROM permission_requests WHERE run_id = ? AND status = 'pending'`, runId) as RequestRow[]).map(toRequest);
  }

  /** What the last run asked and nobody ever answered. */
  unansweredRequests(discussionId: string) {
    const runId = this.latestRunId(discussionId);
    return runId ? (this.#all(`SELECT title FROM permission_requests WHERE run_id = ? GROUP BY title HAVING min(status = 'expired') = 1 ORDER BY max(rowid) DESC LIMIT 10`, runId) as { title: string }[]).map(({ title }) => title) : [];
  }

  setRequestStatus(id: string, status: RequestStatus, sessionApproval: PermissionRequest["sessionApproval"]) {
    this.#run(`UPDATE permission_requests SET status = ?, session_approval = ? WHERE id = ?`, status, sessionApproval ?? null, id);
  }

  saveSidebarOrder(projectId: string, discussionIds: string[]) {
    this.#run(`UPDATE projects SET sidebar_order = ? WHERE id = ?`, toJson(discussionIds), projectId);
  }

  saveSidebarWidth(width: number) {
    this.#run(`INSERT INTO window_settings (only_row, sidebar_width) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET sidebar_width = excluded.sidebar_width`, width);
  }

  saveCommitDetailsWidth(width: number) {
    this.#run(`INSERT INTO commit_settings (only_row, details_width) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET details_width = excluded.details_width`, width);
  }

  saveFilePaneWidth(part: FilePanePart, width: number) {
    this.#run(`INSERT INTO file_pane_widths (part, width) VALUES (?, ?) ON CONFLICT (part) DO UPDATE SET width = excluded.width`, part, width);
  }

  saveExperimentPaneWidth(width: number | null) {
    if (width === null) this.#run(`DELETE FROM experiment_settings`);
    else this.#run(`INSERT INTO experiment_settings (only_row, pane_width) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET pane_width = excluded.pane_width`, width);
  }

  #experimentPaneWidth() {
    const { width } = (this.#get(`SELECT pane_width AS width FROM experiment_settings`) ?? { width: null }) as { width: number | null };
    return width !== null && width >= experimentPaneWidths.min && width <= experimentPaneWidths.max ? width : null;
  }

  #filePaneWidths(): WorkspaceSnapshot["filePaneWidths"] {
    const rows = this.#all(`SELECT part, width FROM file_pane_widths`) as { part: FilePanePart; width: number }[];
    return { pane: null, tree: filePaneWidths.tree.initial, ...Object.fromEntries(rows.map(({ part, width }) => [part, width])) };
  }

  octies(command: Extract<import("@octave/contracts").CoreCommand, { type: "octies.global" | "octies.budget" | "octies.get" | "octies.save" | "octies.assign" }>): import("@octave/contracts").Library {
    if (command.type === "octies.get") return this.#octieLibrary();
    return this.transaction(() => {
      const now = Date.now();
      // Settle elapsed occurrences under the old schedule before replacing
      // it. Advancing while disabled prevents a replay on re-enable.
      if (command.type !== "octies.budget") {
        const scopes = octieScopes(this.#octieLibrary(), () => "local");
        for (const {id,octie} of this.openOcties()) {
          const schedule = scopes.find(s=>s.key===octie.scope)?.template.schedule;
          if (schedule) {
            let at = nextOctieTime(schedule,octie.checked ?? octie.started);
            while (at <= now) {
              octie.skipped++;
              at = nextOctieTime(schedule,at);
            }
          }
          octie.checked = now;
          this.saveOctieRun(id,octie);
        }
      }
      this.#configureOctie(command);
      const library = this.#octieLibrary();
      this.#syncOctieSchedules(library, now);
      return library;
    });
  }

  #configureOctie(command: Extract<import("@octave/contracts").CoreCommand, { type: "octies.global" | "octies.budget" | "octies.save" | "octies.assign" }>) {
    if (command.type === "octies.global") {
      const config = command.config;
      for (const project of config.projects) {
        if (!this.#get("SELECT 1 FROM projects WHERE id = ?", project)) throw new Error("Unknown project");
      }
      this.#run("INSERT INTO octie_globals VALUES (?, ?) ON CONFLICT(template) DO UPDATE SET data = excluded.data", config.templateId, toJson(config));
    } else if (command.type === "octies.budget") {
      this.#run("INSERT INTO octie_budget VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data", toJson(command.budget));
    } else if (command.type === "octies.save") {
      this.#run("INSERT INTO octie_templates VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data", command.template.id, toJson(command.template));
    } else if (command.type === "octies.assign") {
      const { projectId, templateId, overrides } = command;
      if (!this.#get("SELECT 1 FROM octie_templates WHERE id = ?", templateId)) throw new Error("Unknown template");
      this.#run("INSERT INTO octie_assignments VALUES (?, ?, ?) ON CONFLICT(project, template) DO UPDATE SET data = excluded.data", projectId, templateId, toJson({ projectId, templateId, overrides }));
    }
  }

  #octieLibrary(): Library {
    const rows = <T>(sql: string): T[] => (this.#database.prepare(sql).all() as { data: string }[]).map(row => JSON.parse(row.data) as T);
    const globals = rows<import("@octave/contracts").GlobalOctie>("SELECT data FROM octie_globals");
    const [budget] = rows<import("@octave/contracts").OctieBudget>("SELECT data FROM octie_budget");
    return { ...(budget && { budget }), ...(globals.length && { globals }), templates: rows("SELECT data FROM octie_templates"), assignments: rows("SELECT data FROM octie_assignments") };
  }

  // A schedule's cursor belongs to the scope. It moves only on a cron change,
  // disable/re-enable, or acknowledgement of a covered time.
  #syncOctieSchedules(library: Library, now: number) {
    const preferences = this.launches.preferences();
    const scopes = octieScopes(library, id => effectiveRunner(preferences,id,"discussion"));
    const previous = new Map((this.#all("SELECT * FROM octie_schedule") as { scope:string; cron:string; cursor:number }[])
      .map(row => [row.scope,row]));
    const scheduled = scopes.map(scope => {
      const schedule = scope.template.schedule;
      const cron = cronExpressions({ ...schedule, days:[...schedule.days].sort() }).join("\n");
      const row = previous.get(scope.key);
      previous.delete(scope.key);
      const cursor = row?.cron === cron ? row.cursor : now;
      if (row?.cron !== cron) this.#run("INSERT OR REPLACE INTO octie_schedule VALUES (?, ?, ?)", scope.key, cron, cursor);
      return { ...scope, due:nextOctieTime(schedule,cursor) };
    });
    for (const key of previous.keys()) this.#run("DELETE FROM octie_schedule WHERE scope = ?", key);
    return scheduled;
  }

  dueOcties(now: number, ready: (runner:string, projects:string[], key:string) => boolean, open: ReadonlySet<string>,
    activeCatchUps: number, remaining: number) {
    const library = this.#octieLibrary();
    const scheduled = this.#syncOctieSchedules(library,now);
    for (const scope of scheduled) {
      if (scope.due <= now && open.has(scope.key)) this.coverOctieThrough(scope.key,now);
    }
    const available = scheduled.filter(s => remaining > 0 && s.due <= now && !open.has(s.key) && ready(s.runner,s.prepare,s.global ? JSON.stringify(["global",s.template.id]) : s.key));
    const minute = Math.floor(now / 60000) * 60000;
    const regular = available.filter(s => s.due >= minute || nextOctieTime(s.template.schedule,minute-1) === minute);
    const missed = available.filter(s => !regular.includes(s)).sort((a,b) => a.due-b.due);
    const slots = Math.max(0,(library.budget?.concurrency ?? 3) - activeCatchUps);
    return [...regular.map(s=>({...s,catchUp:false})),...missed.slice(0,slots).map(s=>({...s,catchUp:true}))];
  }

  hasOcties() {
    return !!this.#get("SELECT 1 FROM octie_assignments LIMIT 1") || !!this.#get("SELECT 1 FROM octie_schedule LIMIT 1") || !!this.#get("SELECT 1 FROM discussions WHERE octie IS NOT NULL AND closed_at IS NULL LIMIT 1");
  }

  openOcties() {
    return this.#discussions("WHERE octie IS NOT NULL AND closed_at IS NULL") as (Discussion & { octie: OctieRun })[];
  }

  octieRun(id:string) {
    const row=this.#get("SELECT octie FROM discussions WHERE id=? AND octie IS NOT NULL",id) as {octie:string}|undefined;
    return row ? JSON.parse(row.octie) as OctieRun : undefined;
  }

  saveOctieRun(id: string, run: OctieRun): WorkspaceChange {
    this.#run("UPDATE discussions SET octie=? WHERE id=?", toJson(run),id);
    return { type:"discussion.changed", discussion:this.findDiscussion(id)! };
  }

  newerOctie(id:string, scope:string) {
    return !!this.#get("SELECT 1 FROM discussions WHERE octie IS NOT NULL AND rowid > (SELECT rowid FROM discussions WHERE id=?) AND json_extract(octie,'$.scope')=?",id,scope);
  }

  octieBalance(now = Date.now()) {
    const budget = this.#octieLibrary().budget ?? defaultBudget;
    const fmt = new Intl.DateTimeFormat("en-GB", { ...(budget.zone !== "local" && { timeZone:budget.zone }),
      year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"numeric",hourCycle:"h23" });
    const date = Object.fromEntries(fmt.formatToParts(now).map(p=>[p.type,Number(p.value)]));
    const local = new Date(Date.UTC(date["year"]!,date["month"]!-1,date["day"]!));
    const [hour,minute] = budget.time.split(":").map(Number);
    if (date["hour"]!*60 + date["minute"]! < hour!*60+minute!) local.setUTCDate(local.getUTCDate()-1);
    const resetDay = local.getTime()/86400000 - (local.getUTCDay()-budget.day+7)%7;
    const week = Math.floor((resetDay-4)/7);
    const row = this.#get("SELECT week, used FROM octie_meter WHERE id=1") as { week:number; used:number } | undefined;
    if (!row || row.week < week) this.#run("INSERT OR REPLACE INTO octie_meter VALUES(1,?,0)",week);
    const used = row && row.week >= week ? row.used : 0;
    return { used, remaining:budget.tokens-used, budget };
  }

  chargeOctie(id:string, runId:string, total:number, input?:number|null, output?:number|null) {
    const octie = this.octieRun(id);
    if (!octie || this.findRun(runId)?.submissionId !== octie.submission) return [];
    const previous = this.#get("SELECT tokens FROM octie_usage WHERE run=?",runId) as { tokens:number } | undefined;
    const delta = total - (previous?.tokens ?? 0);
    // Provider reports are cumulative within a submission, including earlier research steps.
    const meter = octie.reflection;
    if (meter && (input != null || output != null)) {
      // A total alone cannot identify either reflection dimension.
      meter.input = Math.max(meter.input, meter.baseInput + (input ?? total - output!));
      meter.output = Math.max(meter.output, meter.baseOutput + (output ?? total - input!));
    }
    if (!Number.isSafeInteger(delta) || delta <= 0) return meter ? [this.saveOctieRun(id, octie)] : [];
    this.octieBalance();
    this.#run("INSERT OR REPLACE INTO octie_usage VALUES(?,?)",runId,total);
    this.#run("UPDATE octie_meter SET used=used+? WHERE id=1",delta);
    octie.tokens += delta;
    return [this.saveOctieRun(id,octie)];
  }

  coverOctieThrough(key: string, time: number) {
    this.#run("UPDATE octie_schedule SET cursor = max(cursor, ?) WHERE scope = ?",time,key);
  }

  defaultAgent(): AgentDefault {
    const row = this.#get(`SELECT default_agent AS agent FROM workspace_settings`) as { agent: string | null } | undefined;
    return parseJson<AgentSelection>(row?.agent ?? null);
  }

  /** What can be used of the last answers. `isDamaged` when some of it cannot, and the agents have to be asked again. */
  cachedCatalog(): { catalog: AgentCatalog; isDamaged: boolean } | undefined {
    const row = this.#get(`SELECT content FROM agent_catalog`) as { content: string } | undefined;
    return row && readCatalog(row.content);
  }

  saveCatalog(catalog: AgentCatalog) {
    this.#run(`INSERT INTO agent_catalog (only_row, content) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET content = excluded.content`, JSON.stringify(catalog));
  }

  quotas() {
    // One that cannot be read counts as never heard, which is not the same as nothing used.
    return (this.#all(`SELECT backend_id AS backendId, content FROM agent_quota ORDER BY backend_id`) as { backendId: string; content: string }[]).flatMap(({ backendId, content }) => readQuota(backendId, content) ?? []);
  }

  saveQuota(quota: AgentQuota) {
    this.#run(`INSERT INTO agent_quota (backend_id, content) VALUES (?, ?) ON CONFLICT (backend_id) DO UPDATE SET content = excluded.content`, quota.backendId, JSON.stringify(quota));
  }

  hasDefaultAgent() {
    return this.#get(`SELECT 1 FROM workspace_settings`) !== undefined;
  }

  saveDefaultAgent(agent: AgentDefault) {
    this.#run(`INSERT INTO workspace_settings (only_row, default_agent) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET default_agent = excluded.default_agent`, toJson(agent));
  }

  disabledAgents() {
    return new Set((this.#all(`SELECT backend_id AS id FROM disabled_agents`) as { id: string }[]).map(({ id }) => id));
  }

  setAgentEnabled(backendId: string, isEnabled: boolean) {
    if (isEnabled) this.#run(`DELETE FROM disabled_agents WHERE backend_id = ?`, backendId);
    else this.#run(`INSERT INTO disabled_agents (backend_id) VALUES (?) ON CONFLICT DO NOTHING`, backendId);
  }

  pinnedModels() {
    return this.#all(`SELECT backend_id AS backendId, model_id AS modelId FROM pinned_models ORDER BY rowid`) as ModelRef[];
  }

  setPinned({ backendId, modelId }: ModelRef, isPinned: boolean) {
    if (isPinned) this.#run(`INSERT INTO pinned_models (backend_id, model_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, backendId, modelId);
    else this.#run(`DELETE FROM pinned_models WHERE backend_id = ? AND model_id = ?`, backendId, modelId);
  }

  historyTools(discussionId: string, active: () => boolean, checkout?: string) {
    const remote = !!this.findDiscussion(discussionId)?.runnerId;
    const roots = () => {
      const discussion = active() && this.findDiscussion(discussionId);
      if (!discussion) return [];
      if (remote) return this.discussionResearch(discussion).researchRoots;
      return checkout ? [checkout] : this.researchRoots(discussionId);
    };
    return [...historyTools(this.#database, discussionId, active), gitHistory(roots, remote)];
  }

  firstPrompt(discussionId: string) {
    const row = this.#database.prepare("SELECT text FROM entries WHERE discussion_id = ? AND role = 'user' ORDER BY position LIMIT 1").get(discussionId);
    return typeof row?.["text"] === "string" ? row["text"] : null;
  }

  /** The goal of each, or what it began with. Nothing for one that is unknown or empty. */
  historyTopics(discussionIds: readonly string[]): HistoryTopic[] {
    const briefs = this.briefs.briefs(discussionIds);
    const works = new Map(this.implementations.ofDiscussions(discussionIds).map((work) => [work.discussionId, work]));
    const topics = new Map<string, HistoryTopic>();
    for (const discussionId of discussionIds) {
      const work = works.get(discussionId);
      const goal = plainLine((work ? goalOfScope(work.scope.markdown) : goalOfBrief(briefs[discussionId])) ?? "");
      if (goal) topics.set(discussionId, { discussionId, goal });
    }
    for (const { discussionId, text } of openings(this.#database, discussionIds.filter((id) => !topics.has(id)))) topics.set(discussionId, { discussionId, opening: text });
    return [...topics.values()];
  }

  searchHistory(projectId: string, query: string) {
    return searchMessages(this.#database, projectId, query);
  }

  /** Rows are only ever added at the end, so a position keeps pointing at the same place. */
  history(discussionId: string, before: number | null): HistoryPage {
    const rows = this.#all(
      `SELECT rowid AS position, ${runColumns} FROM runs WHERE discussion_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?`,
      discussionId,
      before ?? Number.MAX_SAFE_INTEGER,
      historyPageSize + 1,
    ) as { position: number }[];
    const page = rows.slice(0, historyPageSize).toReversed();
    const runs = page.map(({ position: _position, ...run }) => readRun(run));
    const ofRuns = `run_id IN (SELECT value FROM json_each(?))`;
    const ids = JSON.stringify(runs.map(({ id }) => id));
    return {
      runs,
      entries: this.#all(`SELECT ${entryColumns} FROM entries WHERE ${ofRuns} ORDER BY position`, ids) as Entry[],
      requests: (this.#all(`SELECT ${requestColumns} FROM permission_requests WHERE ${ofRuns} ORDER BY rowid`, ids) as RequestRow[]).map(toRequest),
      older: rows.length > historyPageSize ? page[0]!.position : null,
    };
  }

  /** Whether a window and an agent can get everything that was said there. Closed ones are looked at when they are opened. */
  isReadable(discussionId: string) {
    return this.#firstPage(discussionId) !== undefined;
  }

  /** The latest part of a discussion. Undefined when its record is damaged. */
  #firstPage(discussionId: string): HistoryPage | undefined {
    try {
      const row = this.#get(`SELECT ${discussionColumns} FROM discussions WHERE id = ?`, discussionId) as DiscussionRow | undefined;
      if (row && isDamaged(row)) return undefined;
      this.implementations.findByDiscussion(discussionId);
      return this.history(discussionId, null);
    } catch (error) {
      if (isStorageFailure(error)) throw error;
      return undefined;
    }
  }

  /** Undefined for an unknown discussion. */
  content(discussionId: string): Omit<DiscussionContent, "sequence"> | undefined {
    if (!this.hasDiscussion(discussionId)) return undefined;
    const family = this.#family([discussionId]);
    return { details: family.ids, ...this.#details(family.withMessages, family.ids), scopes: this.implementations.scopes(family.ids), ...this.ideas.around(family.ids) };
  }

  /** The discussions that come along with these, and whose briefs somebody is about to see. */
  detailed(opened: readonly string[]) {
    return this.#family(opened).ids;
  }

  /**
   * What somebody sees who opens these: the discussion with its threads, and the one that an implementation was planned in.
   * Closed ones have messages only when they were asked for. Pages of all others come when they are opened.
   */
  #family(opened: readonly string[]) {
    const rows = this.#all(
      `WITH asked(id) AS (SELECT value FROM json_each(?)),
         mains(id) AS (SELECT coalesce(json_extract(CASE WHEN json_valid(focus) THEN focus END, '$.mainId'), id) FROM discussions WHERE id IN (SELECT id FROM asked)),
         members(id) AS (
           SELECT id FROM discussions WHERE id IN (SELECT id FROM mains) OR id IN (SELECT id FROM asked)
           OR (focus IS NOT NULL AND json_extract(CASE WHEN json_valid(focus) THEN focus END, '$.mainId') IN (SELECT id FROM mains))
         )
       SELECT id, closed_at IS NULL OR id IN (SELECT id FROM asked) AS hasMessages FROM discussions WHERE id IN (SELECT id FROM members)
       UNION ALL SELECT DISTINCT planning_discussion_id, 0 FROM implementations
         WHERE discussion_id IN (SELECT id FROM members) AND planning_discussion_id IS NOT NULL AND planning_discussion_id NOT IN (SELECT id FROM members)`,
      JSON.stringify(opened),
    ) as { id: string; hasMessages: number }[];
    return { ids: rows.map(({ id }) => id), withMessages: rows.filter(({ hasMessages }) => hasMessages).map(({ id }) => id) };
  }

  /** Open discussions of a project that nobody has begun to use. A draft can still have words. */
  unusedDiscussions(projectId: string) {
    const hasNone = (table: string, column = "discussion_id") => `AND NOT EXISTS (SELECT 1 FROM ${table} WHERE ${table}.${column} = discussions.id)`;
    return (this.#all(
      `SELECT id FROM discussions WHERE home_project_id = ? AND closed_at IS NULL AND title_is_provisional = 1 AND focus IS NULL AND agent IS NULL
       ${["discussion_links", "briefs", "runs", "code_comments", "design_comments", "decisions", "idea_links", "design_directions", "implementations", "brief_drafts", "brief_revisions"].map((table) => hasNone(table)).join("\n       ")} ${hasNone("discussion_runners", "discussion")}
       ORDER BY position, rowid`,
      projectId,
    ) as { id: string }[]).map(({ id }) => id);
  }

  /** For the given discussions, or for all without the second argument. */
  #details(withMessages: readonly string[], ids?: readonly string[]): DiscussionDetails {
    const pages = withMessages.map((id) => ({ id, page: this.#firstPage(id) }));
    // One that cannot be read must not take the others with it. Nothing in it is changed.
    const unreadable = pages.filter(({ page }) => !page).map(({ id }) => id);
    const readable = pages.flatMap(({ id, page }) => (page ? [{ id, ...page }] : []));
    const isOwn = ids ? `discussion_id IN (SELECT value FROM json_each(?))` : "1";
    const values = ids ? [JSON.stringify(ids)] : [];
    return {
      ...(unreadable.length > 0 && { unreadable }),
      older: Object.fromEntries(readable.map(({ id, older }) => [id, older])),
      entries: readable.flatMap(({ entries }) => entries),
      runs: readable.flatMap(({ runs }) => runs),
      requests: readable.flatMap(({ requests }) => requests),
      comments: (this.#all(`SELECT ${commentColumns} FROM passage_comments WHERE ${inDraft} AND ${isOwn} ORDER BY rowid`, ...values) as CommentRow[]).map(readComment),
      codeComments: this.review.draftComments(ids),
      designComments: this.designComments.drafts(ids),
      turns: ids ? this.turns.ofAll(ids) : this.turns.all(),
      decisions: this.#all(`SELECT ${decisionColumns} FROM decisions WHERE ${isOwn} ORDER BY rowid`, ...values) as DecisionRecord[],
      briefs: this.briefs.briefs(ids),
      briefWork: this.briefs.snapshot(ids),
      designs: this.designs.snapshot(ids),
    };
  }

  /** As much of the other open discussions as the sidebar, notifications and questions before closing need. */
  #outlines(discussions: readonly Discussion[], { ids, withMessages }: { ids: readonly string[]; withMessages: readonly string[] }, since: number | undefined) {
    const open = discussions.filter(({ closedAt }) => closedAt === null).map(({ id }) => id);
    const others = JSON.stringify(open.filter((id) => !withMessages.includes(id)));
    const isOther = `discussion_id IN (SELECT value FROM json_each(?))`;
    return {
      runs: this.#all(`SELECT ${runColumns} FROM runs WHERE rowid IN (SELECT max(rowid) FROM runs WHERE ${isOther} GROUP BY discussion_id) OR (status IN ${liveStatuses} AND ${isOther}) ORDER BY rowid`, others, others).flatMap((row) => readOrSkip(() => readRun(row))),
      requests: (this.#all(`SELECT ${requestColumns} FROM permission_requests WHERE status = 'pending' AND ${isOther} ORDER BY rowid`, others) as RequestRow[]).flatMap((row) => readOrSkip(() => toRequest(row))),
      outlines: this.briefs.outlines(open.filter((id) => !ids.includes(id))),
      drafting: this.briefs.drafting(),
      replied: since === undefined ? [] : [...this.#replies].filter(([, sequence]) => sequence > since).map(([id]) => id),
    };
  }

  /** The event of the last word of an agent in each discussion since the core started. */
  noteReply(discussionId: string, sequence: number) {
    this.#replies.set(discussionId, sequence);
  }

  /** Everything, or what this view needs. */
  snapshot(view?: WorkspaceView): Omit<WorkspaceSnapshot, "sequence" | "catalog" | "memorySettings"> {
    const discussions = this.#discussions();
    const family = view && this.#family(view.opened);
    const details = family ? this.#details(family.withMessages, family.ids) : this.#details(discussions.filter(({ closedAt }) => closedAt === null).map(({ id }) => id));
    const others = view && this.#outlines(discussions, family!, view.since);
    const scopes = family && this.implementations.scopes(family.ids);
    const wanted = view && JSON.stringify(view.drafts);
    const drafts = this.#all(`SELECT discussion_id AS discussionId, text FROM drafts ${wanted === undefined ? "" : "WHERE discussion_id IN (SELECT value FROM json_each(?))"}`, ...(wanted === undefined ? [] : [wanted])) as { discussionId: string; text: string }[];
    const orders = this.#all(`SELECT id, sidebar_order FROM projects WHERE sidebar_order IS NOT NULL`) as { id: string; sidebar_order: string }[];
    const settings = this.#get(`SELECT sidebar_width AS sidebarWidth FROM window_settings`) as { sidebarWidth: number } | undefined;
    const commits = this.#get(`SELECT details_width AS width FROM commit_settings`) as { width: number } | undefined;

    return {
      projects: this.#projects(),
      discussions,
      ...details,
      ...(others && { ...others, runs: [...others.runs, ...details.runs], requests: [...others.requests, ...details.requests], details: family!.ids, ideasOf: view.ideas }),
      drafts: Object.fromEntries(drafts.map(({ discussionId, text }) => [discussionId, text])),
      repositories: this.review.repositories(),
      implementations: scopes ? this.implementations.outlines().map((work) => (scopes[work.id] === undefined ? work : { ...work, scope: { ...work.scope, markdown: scopes[work.id]! } })) : this.implementations.snapshot(),
      features: this.features.snapshot(),
      steers: (this.#all(`SELECT ${steerColumns} FROM steers WHERE status <> 'read' AND resolution IS NULL ORDER BY rowid`) as SteerRow[]).map(readSteer),
      quotas: this.quotas(),
      ideas: family ? this.ideas.view(view.ideas, family.ids) : this.ideas.snapshot(),
      // Without a usable one, a project shows its discussions as if nobody had moved them.
      ...(orders.length && { sidebarOrders: Object.fromEntries(orders.flatMap(({ id, sidebar_order }) => { const order = readSidebarOrder(sidebar_order); return order ? [[id, order]] : []; })) }),
      recentSessions: this.recent.list(),
      sidebarWidth: settings?.sidebarWidth ?? sidebarWidths.initial,
      commitDetailsWidth: commits?.width ?? null,
      filePaneWidths: this.#filePaneWidths(),
      experimentPaneWidth: this.#experimentPaneWidth(),
      defaultAgent: this.defaultAgent(),
      runners: this.launches.machines(),
      runnerPreferences: this.launches.preferences(),
      pinnedModels: this.pinnedModels(),
      phoneSizes: this.designs.phoneSizes(),
      cleanupTiming: this.cleanup.timing(),
      cleansDropped: this.cleanup.includesDropped(),
    };
  }

  /** Those without an agent of their own, open or closed. */
  followingDefault() {
    return this.#discussions(`WHERE agent IS NULL`);
  }

  #projects(where = "", ...values: SQLInputValue[]) {
    const rows = this.#all(`SELECT id, name, color, agent_override AS agentOverride, setup_command AS setup, auto_permissions AS auto FROM projects ${where} ORDER BY position, rowid`, ...values) as (Omit<Project, "agentOverride"> & { setup: string | null; auto: number; agentOverride: string | null })[];
    const overrides = this.cleanup.overrides();
    return rows.map(({ auto, setup, ...row }): Project => {
      const cleanup = overrides.get(row.id);
      return { ...row, ...(setup !== null && { setupCommand: setup }), ...(auto === 1 && { autoPermissions: true }), agentOverride: parseJson<NonNullable<ProjectAgentOverride>>(row.agentOverride), ...(cleanup && { cleanup }) };
    });
  }

  #discussions(where = "", ...values: SQLInputValue[]) {
    const rows = this.#all(`SELECT ${discussionColumns} FROM discussions ${where} ORDER BY position, rowid`, ...values) as DiscussionRow[];
    const links = Map.groupBy(this.#all(`SELECT discussion_id AS discussionId, project_id AS projectId, research FROM discussion_links ORDER BY rowid`) as { discussionId: string; projectId: string; research: number }[], ({ discussionId }) => discussionId);
    return rows.map(({ octieJson, note, focusJson, notesJson, runnerId, ...row }): Discussion => {
      const linked = links.get(row.id) ?? [];
      const researchProjectIds = linked.filter(({ research }) => research).map(({ projectId }) => projectId);
      return {
        ...row, ...readOr<Pick<Discussion,"octie">>(octieJson, octie => ({ octie })), ...readOr<Pick<Discussion, "questionNotes">>(notesJson, (questionNotes) => ({ questionNotes })), ...readOr<Pick<Discussion, "focus">>(focusJson, (focus) => ({ focus })), isTitleProvisional: Boolean(row.isTitleProvisional), agent: readOr<AgentSelection>(row.agent) ?? null,
        linkedProjectIds: linked.map(({ projectId }) => projectId),
        ...(runnerId && { runnerId }),
        ...(researchProjectIds.length && { researchProjectIds }),
        ...(note !== null && { note }),
      };
    });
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

type DiscussionRow = { octieJson:string | null } & Omit<Discussion, "agent" | "linkedProjectIds" | "isTitleProvisional" | "note"> & { focusJson: string | null; notesJson: string | null; agent: string | null; note: string | null; isTitleProvisional: number };

/** Undefined for nothing and for something damaged. `isDamaged` tells them apart. */
function readOr<Value>(text: string | null, wrap: (value: never) => Value = (value) => value): Value | undefined {
  if (!text) return undefined;
  try {
    return wrap(JSON.parse(text) as never);
  } catch {
    return undefined;
  }
}

/** A damaged row is missing in an overview. Opening its discussion says what is wrong with it. */
function readOrSkip<Value>(read: () => Value): Value[] {
  try {
    return [read()];
  } catch {
    return [];
  }
}

const isDamaged = ({ focusJson, notesJson, agent }: DiscussionRow) => [focusJson, notesJson, agent].some((text) => text && readOr<object>(text) === undefined);

interface SteerParts {
  hold: QueueHold | null;
  undelivered: string | null;
}
type SteerRow = Omit<Steer, keyof SteerParts> & SteerParts;

function readSteer<Row extends SteerParts>({ hold, undelivered, ...steer }: Row): Omit<Row, keyof SteerParts> & Pick<Steer, keyof SteerParts> {
  return { ...steer, ...(hold !== null && { hold }), ...(undelivered !== null && { undelivered: JSON.parse(undelivered) as UndeliveredAttachment }) };
}

function readRun(row: unknown): Run {
  const { actionCount, agent, effectiveAgent, usage, repliesJson, checksJson, startedMs, finishedMs, outage: outageJson, pause: pauseJson, accountProblemCode, undeliveredJson, runnerSetupJson, startErrorJson, ...run } = row as { startErrorJson: string | null; undeliveredJson: string | null; runnerSetupJson: string | null; accountProblemCode: AccountProblem | null; actionCount: number | null; outage: string | null; pause: string | null; repliesJson: string | null; checksJson: string | null; startedMs: number | null; finishedMs: number | null } & Omit<Run, "agent" | "effectiveAgent" | "usage" | "outage" | "pause"> & { agent: string; effectiveAgent: string | null; usage: string | null };
  const quickReplies = parseJson<string[]>(repliesJson);
  const checks = parseJson<NonNullable<Run["checks"]>>(checksJson);
  if (checks && finishedMs !== null) {
    for (const check of checks) check.ended ??= finishedMs;
  }
  const outage = parseJson<RunOutage>(outageJson);
  const pause = parseJson<RunPause>(pauseJson);
  const undelivered = parseJson<UndeliveredAttachment>(undeliveredJson);
  const runnerSetup = parseJson<RunnerSetupIssue>(runnerSetupJson);
  const startError = parseJson<AgentStartError>(startErrorJson);
  const timing = startedMs === null ? undefined : { started: startedMs, ...(finishedMs !== null && { ended: finishedMs }) };
  return { ...run, ...(timing && { timing }), ...(actionCount && { activityCount: actionCount }), ...(outage && { outage }), ...(pause && { pause }), ...(accountProblemCode && { accountProblem: accountProblemCode }), ...(undelivered && { undelivered }), ...(runnerSetup && { runnerSetup }), ...(startError && { startError }), ...(quickReplies && { quickReplies }), ...(checks && { checks }), agent: JSON.parse(agent) as AgentSelection, effectiveAgent: parseJson<AgentSelection>(effectiveAgent), usage: readUsage(usage) };
}

/** Runs from before the breakdown was kept only have their totals. */
function readUsage(text: string | null): RunUsage | null {
  const usage = parseJson<Omit<RunUsage, "models"> & Partial<RunUsage>>(text);
  return usage && { ...usage, models: usage.models ?? null, leftOut: usage.leftOut ?? null };
}

function parseJson<Value>(text: string | null) {
  return text === null ? null : (JSON.parse(text) as Value);
}

function toJson(value: unknown) {
  return value === null ? null : JSON.stringify(value);
}

function open(path: string, worker:boolean) {
  let database: DatabaseSync | undefined;
  try {
    // The wait covers a previous owner that was killed and has not released its lock yet.
    database = new DatabaseSync(path, { timeout: worker ? 50 : 2000 });
    // The exclusive lock is held until close, so a second writer fails here even if it got past the window lock.
    database.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; BEGIN EXCLUSIVE; COMMIT");
    return database;
  } catch (error) {
    database?.close();
    const code = (error as { errcode?: number }).errcode;
    throw new StartupError(code === 5 || code === 261 ? "database-in-use" : "database-unreadable", error);
  }
}
