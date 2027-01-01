import { createHash } from "node:crypto";
import { designPageIntro, designRequest, renderDesignComment, renderMessage, withoutDesignRequest, withoutSelectedDesign, type AgentSelection, type CodeComment, type DesignComment, targetTrail, type CommentTarget, type Entry, type PassageComment, type RunFailure, type RunUsage, type UsageScope, type UsageSource } from "@octave/contracts";
import type { DeliveryStatus, ReviewComment, UserMessageDelivery } from "../../decision-evidence.ts";
import type { RunRates } from "../../pricing/rates.ts";
import type { StoredUsage } from "../../pricing/usage.ts";
import type { Sql } from "./sql.ts";

export type GapReason = "tool-unavailable" | "interrupted" | "rejected" | "correction";
export type GapState = "none" | "covered" | "open" | "uncertain" | "given-up";

export interface Delivery {
  submissionId: string;
  ref: string;
  discussionId: string;
  runId: string;
  sessionId: string | null;
  entryId: string | null;
  position: number;
  status: DeliveryStatus;
  isPrompt: number;
  isGenerated: number;
  /** Sent while reporting was off, so nothing may be read out of it. */
  wasOff: number;
  comments: ReviewComment[];
  gap: GapReason | null;
  gapState: GapState;
  gapAttempts: number;
  checkedAt: number | null;
}

export interface StoredReport {
  id: number;
  discussionId: string;
  runId: string;
  /** The last message that the agent had read when it reported. */
  readThrough: number;
  items: unknown[];
}

export interface StoredJob {
  id: string;
  discussionId: string;
  agent: AgentSelection;
  watermark: number;
  submissionIds: string[];
  tokenLimit: number;
}

export type JobEnd = "completed" | "cancelled" | "failed" | "uncertain";

const columns = `submission_id AS submissionId, ref, discussion_id AS discussionId, run_id AS runId, session_id AS sessionId, entry_id AS entryId, position, status, is_prompt AS isPrompt, is_generated AS isGenerated, was_off AS wasOff, comments,
  gap, gap_state AS gapState, gap_attempts AS gapAttempts, checked_at AS checkedAt`;

const maxAttempts = 2;

/** The tokens of one request. Without a complete report, it counts with its whole limit. */
const countedTokens = `iif(json_extract(usage, '$.totalTokens') IS NULL OR json_extract(usage, '$.leftOut') IS NOT NULL, max(token_limit, coalesce(json_extract(usage, '$.totalTokens'), 0)), json_extract(usage, '$.totalTokens'))`;

const countSaved = (outcomes: string | null) => (JSON.parse(outcomes ?? "[]") as string[]).filter((outcome) => outcome === "saved" || outcome === "replaced").length;

/** Can only happen before the prompt is sent. Others can come at any time, so the connection says it for those. */
const unsentFailures: ReadonlySet<RunFailure> = new Set(["not-installed", "start-failed", "start-timeout", "billing-unclear", "option-unavailable", "session-lost", "workspace-unavailable", "attachment-undelivered", "runner-setup", "tools-missing"]);

export const wasNeverSent = (failure: RunFailure | null) => failure !== null && unsentFailures.has(failure);

/** Names the part of a review that was typed without a passage. */
const remark = "remark";

/** What agents read, what they said about it, and what nobody has looked at yet. */
export class Ledger {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
  }

  find(submissionId: string) {
    return this.#deliveries(`submission_id = ?`, submissionId)[0];
  }

  findPrompt(runId: string) {
    return this.#deliveries(`run_id = ? AND is_prompt = 1`, runId)[0];
  }

  /** Oldest first. */
  ofRun(runId: string) {
    return this.#deliveries(`run_id = ?`, runId);
  }

  ofDiscussion(discussionId: string) {
    return this.#deliveries(`discussion_id = ?`, discussionId);
  }

  add({ submissionId, discussionId, runId, entryId, text, isPrompt, isGenerated, wasOff }: { submissionId: string; discussionId: string; runId: string; entryId: string | null; text: string; isPrompt: boolean; isGenerated: boolean; wasOff: boolean }) {
    this.#sql.run(
      `INSERT INTO memory_deliveries (submission_id, ref, discussion_id, run_id, session_id, entry_id, position, status, is_prompt, is_generated, was_off, comments)
       VALUES (?, ?, ?, ?, (SELECT session_id FROM runs WHERE id = ?), ?, ?, 'pending', ?, ?, ?, ?)`,
      submissionId,
      this.#nextRef(discussionId),
      discussionId,
      runId,
      runId,
      entryId,
      this.#sql.tick(),
      Number(isPrompt),
      Number(isGenerated),
      Number(wasOff),
      JSON.stringify(this.#commentsOf(isPrompt ? "run_id" : "steer_id", isPrompt ? runId : submissionId, text)),
    );
  }

  /** What the next message of the discussion would be called, with its remarks. The same as `add` gives it, so a preview can show it. */
  previewNext(discussionId: string, text: string): Pick<Delivery, "ref" | "comments"> {
    return { ref: this.#nextRef(discussionId), comments: this.#commentsOf("draft", discussionId, text) };
  }

  /** From the number of messages before it. It says nothing about the message, and only means something inside of the discussion. */
  #nextRef(discussionId: string) {
    const { count } = this.#sql.get<{ count: number }>(`SELECT count(*) AS count FROM memory_deliveries WHERE discussion_id = ?`, discussionId)!;
    return `m-${createHash("sha256").update(JSON.stringify([discussionId, count])).digest("hex").slice(0, 10)}`;
  }

  setRead(submissionId: string, { runId, entryId }: { runId: string; entryId: string }) {
    this.#sql.run(`UPDATE memory_deliveries SET status = 'read', run_id = ?, entry_id = ? WHERE submission_id = ? AND status = 'pending'`, runId, entryId, submissionId);
  }

  /** Only the first verdict counts. */
  setStatus(submissionId: string, status: DeliveryStatus) {
    return this.#sql.run(`UPDATE memory_deliveries SET status = ? WHERE submission_id = ? AND status = 'pending'`, status, submissionId) > 0;
  }

  hasPending(discussionId: string) {
    return this.#sql.get(`SELECT 1 FROM memory_deliveries WHERE discussion_id = ? AND status = 'pending'`, discussionId) !== undefined;
  }

  setGap(submissionId: string, state: GapState, reason: GapReason | null, checkedAt: number | null) {
    this.#sql.run(`UPDATE memory_deliveries SET gap_state = ?, gap = ?, checked_at = ? WHERE submission_id = ?`, state, reason, checkedAt, submissionId);
  }

  setGapState(submissionIds: readonly string[], state: GapState) {
    this.#sql.run(`UPDATE memory_deliveries SET gap_state = ? WHERE submission_id IN (SELECT value FROM json_each(?))`, state, JSON.stringify(submissionIds));
  }

  /** After a request that did not close them. A gap that stays open for this often is left alone, so it cannot cost without end. */
  reopen(submissionIds: readonly string[]) {
    this.#sql.run(`UPDATE memory_deliveries SET gap_state = iif(gap_attempts + 1 >= ?, 'given-up', 'open'), gap_attempts = gap_attempts + 1 WHERE submission_id IN (SELECT value FROM json_each(?))`, maxAttempts, JSON.stringify(submissionIds));
  }

  openGaps(discussionId: string) {
    return this.#deliveries(`discussion_id = ? AND gap_state = 'open'`, discussionId);
  }

  discussionsWithGaps() {
    return this.#sql
      .all<{ discussionId: string; count: number; hasCorrection: number; idleSince: number }>(
        `SELECT discussion_id AS discussionId, count(*) AS count, max(gap = 'correction') AS hasCorrection,
           (SELECT max(checked_at) FROM memory_deliveries AS any_message WHERE any_message.discussion_id = gaps.discussion_id) AS idleSince
         FROM memory_deliveries AS gaps WHERE gap_state = 'open' GROUP BY discussion_id ORDER BY min(position)`,
      )
      .map(({ hasCorrection, ...row }) => ({ ...row, hasCorrection: hasCorrection === 1 }));
  }

  /** For the check of a report. A message that Octave wrote is not here, so nothing can refer to it. */
  forChecks(discussionId: string): UserMessageDelivery[] {
    return this.ofDiscussion(discussionId)
      .filter(({ isGenerated }) => isGenerated === 0)
      .map(({ submissionId, entryId, position, status, comments }) => ({ entryId: entryId ?? submissionId, discussionId, position, status, comments }));
  }

  /** Returns false when this run already said exactly that. */
  addReport({ key, discussionId, runId, readThrough, items }: Omit<StoredReport, "id"> & { key: string }) {
    return this.#sql.run(`INSERT INTO memory_reports (key, discussion_id, run_id, read_through, items, status) VALUES (?, ?, ?, ?, ?, 'waiting') ON CONFLICT (key) DO NOTHING`, key, discussionId, runId, readThrough, JSON.stringify(items)) > 0;
  }

  /** Nobody may save them later, when reporting is on again. */
  dropWaitingReports() {
    this.#sql.run(`UPDATE memory_reports SET status = 'done', outcomes = '["switched-off"]' WHERE status = 'waiting'`);
  }

  /** Whoever switches reporting off during a reply means its messages too. Like those sent afterwards, they are never read later. */
  leaveOutUnchecked() {
    this.#sql.run(`UPDATE memory_deliveries SET was_off = 1 WHERE checked_at IS NULL`);
  }

  waitingReports(discussionId: string): StoredReport[] {
    const rows = this.#sql.all<Omit<StoredReport, "items"> & { items: string }>(`SELECT id, discussion_id AS discussionId, run_id AS runId, read_through AS readThrough, items FROM memory_reports WHERE discussion_id = ? AND status = 'waiting' ORDER BY id`, discussionId);
    return rows.map((row) => ({ ...row, items: JSON.parse(row.items) as unknown[] }));
  }

  finishReport(id: number, outcomes: readonly string[]) {
    this.#sql.run(`UPDATE memory_reports SET status = 'done', outcomes = ? WHERE id = ?`, JSON.stringify(outcomes), id);
  }

  noteTool(connectionId: string, discussionId: string, { isOffered = false, calls = 0, inputCharacters = 0, noteCharacters = 0 }) {
    this.#sql.run(
      `INSERT INTO memory_tool_use (connection_id, discussion_id, is_offered, calls, input_characters, note_characters, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (connection_id) DO UPDATE SET is_offered = max(is_offered, excluded.is_offered), calls = calls + excluded.calls,
         input_characters = input_characters + excluded.input_characters, note_characters = note_characters + excluded.note_characters`,
      connectionId,
      discussionId,
      Number(isOffered),
      calls,
      inputCharacters,
      noteCharacters,
      Date.now(),
    );
  }

  hadTool(runId: string) {
    return this.#sql.get(`SELECT 1 FROM memory_tool_use WHERE is_offered = 1 AND connection_id = (SELECT connection_id FROM runs WHERE id = ?)`, runId) !== undefined;
  }

  toolUse(discussionId: string) {
    return this.#sql.get<{ connections: number; offered: number; calls: number; inputCharacters: number; noteCharacters: number }>(
      `SELECT count(*) AS connections, coalesce(sum(is_offered), 0) AS offered, coalesce(sum(calls), 0) AS calls, coalesce(sum(input_characters), 0) AS inputCharacters, coalesce(sum(note_characters), 0) AS noteCharacters FROM memory_tool_use WHERE discussion_id = ?`,
      discussionId,
    )!;
  }

  gaps(discussionId: string) {
    return this.#sql.all<{ state: GapState; reason: GapReason; count: number }>(`SELECT gap_state AS state, gap AS reason, count(*) AS count FROM memory_deliveries WHERE discussion_id = ? AND gap IS NOT NULL GROUP BY gap_state, gap ORDER BY gap_state, gap`, discussionId);
  }

  addJob({ id, discussionId, agent, watermark, submissionIds, tokenLimit }: StoredJob, startedAt: number) {
    this.#sql.run(
      `INSERT INTO memory_jobs (id, discussion_id, status, agent, watermark, submission_ids, token_limit, started_at) VALUES (?, ?, 'running', ?, ?, ?, ?, ?)`,
      id,
      discussionId,
      JSON.stringify(agent),
      watermark,
      JSON.stringify(submissionIds),
      tokenLimit,
      startedAt,
    );
  }

  setJobSource(id: string, source: UsageSource) {
    this.#sql.run(`UPDATE memory_jobs SET source = ? WHERE id = ?`, source, id);
  }

  setJobUsage(id: string, usage: RunUsage, rates: RunRates | null) {
    this.#sql.run(`UPDATE memory_jobs SET usage = ?, rates = ? WHERE id = ?`, JSON.stringify(usage), rates && JSON.stringify(rates), id);
  }

  /** `isFree` when no request was made at all. */
  endJob(id: string, status: JobEnd, reason: string | null, { outcomes = null, isFree = false }: { outcomes?: readonly string[] | null; isFree?: boolean } = {}) {
    this.#sql.run(`UPDATE memory_jobs SET status = ?, reason = ?, outcomes = ?, token_limit = iif(?, 0, token_limit) WHERE id = ?`, status, reason, outcomes && JSON.stringify(outcomes), Number(isFree), id);
  }

  runningJobs() {
    return this.#sql.all<{ id: string; discussionId: string; submissionIds: string }>(`SELECT id, discussion_id AS discussionId, submission_ids AS submissionIds FROM memory_jobs WHERE status = 'running'`).map((row) => ({ ...row, submissionIds: JSON.parse(row.submissionIds) as string[] }));
  }

  /** A request that did not say what it used counts as its whole limit. */
  tokensSince(time: number) {
    return this.#sql.get<{ tokens: number }>(
      `SELECT coalesce(sum(${countedTokens}), 0) AS tokens FROM memory_jobs WHERE started_at > ?`,
      time,
    )!.tokens;
  }

  /** When the first request that still counts leaves the 24 hours. */
  oldestJobSince(time: number) {
    return this.#sql.get<{ at: number | null }>(`SELECT min(started_at) AS at FROM memory_jobs WHERE started_at > ? AND (usage IS NOT NULL OR token_limit > 0)`, time)!.at;
  }

  jobsSince(time: number) {
    return this.#sql.get<{ count: number }>(`SELECT count(*) AS count FROM memory_jobs WHERE started_at > ?`, time)!.count;
  }

  /** Newest first. */
  latestJobs(limit: number) {
    return this.#sql
      .all<{ id: string; discussionId: string; startedAt: number; status: JobEnd | "running"; tokens: number | null; countedTokens: number; outcomes: string | null }>(
        `SELECT id, discussion_id AS discussionId, started_at AS startedAt, status, json_extract(usage, '$.totalTokens') AS tokens, ${countedTokens} AS countedTokens, outcomes FROM memory_jobs ORDER BY rowid DESC LIMIT ?`,
        limit,
      )
      .map(({ outcomes, ...job }) => ({ ...job, savedCount: countSaved(outcomes) }));
  }

  /** What agents did with the tool while they answered. */
  reportsSince(time: number) {
    const { replies, reports } = this.#sql.get<{ replies: number; reports: number }>(`SELECT count(*) AS replies, coalesce(sum(calls > 0), 0) AS reports FROM memory_tool_use WHERE is_offered = 1 AND started_at > ?`, time)!;
    const rows = this.#sql.all<{ outcomes: string | null }>(
      `SELECT report.outcomes FROM memory_reports AS report JOIN runs AS run ON run.id = report.run_id JOIN memory_tool_use AS tool ON tool.connection_id = run.connection_id WHERE tool.started_at > ?`,
      time,
    );
    return { replies, reports, savedCount: rows.reduce((sum, { outcomes }) => sum + countSaved(outcomes), 0) };
  }

  usageRecords(scope: UsageScope): StoredUsage[] {
    const [where, value] =
      scope === "everything" ? ["1 = 1"]
      : "discussionId" in scope ? ["discussion_id = ?", scope.discussionId]
      : ["discussion_id IN (SELECT id FROM discussions WHERE home_project_id = ?1 UNION SELECT discussion_id FROM discussion_links WHERE project_id = ?1)", scope.projectId];
    const rows = this.#sql.all<{ discussionId: string; startedMs: number | null; runId: string; backendId: string; source: UsageSource | null; usage: string | null; rates: string | null }>(
      `SELECT discussion_id AS discussionId, started_at AS startedMs, id AS runId, json_extract(agent, '$.backendId') AS backendId, source, usage, rates FROM memory_jobs WHERE status <> 'running' AND ${where} ORDER BY rowid`,
      ...(value === undefined ? [] : [value]),
    );
    return rows.map(({ usage, rates, ...row }) => ({ ...row, usage: usage === null ? null : (JSON.parse(usage) as RunUsage), rates: rates === null ? null : (JSON.parse(rates) as RunRates), turnInSession: 1, previousQuoteUsd: null }));
  }

  /** A review is one message with several remarks. Each is kept apart from the passage that it is about. */
  #commentsOf(owner: "run_id" | "steer_id" | "draft", id: string, text: string): ReviewComment[] {
    const where = owner === "draft" ? `discussion_id = ? AND run_id IS NULL AND steer_id IS NULL` : `${owner} = ?`;
    const passages = this.#sql.all<PassageComment>(`SELECT id, entry_id AS entryId, quote, place, places, text, is_question AS isQuestion FROM passage_comments WHERE ${where} ORDER BY rowid`, id);
    const code = this.#sql
      .all<Omit<CodeComment, "revision" | "discussionId" | "repositoryId" | "isAdded"> & { head: string | null; base: string | null; version: string }>(
        `SELECT id, path, side, start_line AS start, end_line AS "end", repository_name AS repositoryName, excerpt, head, base, version, text FROM code_comments WHERE ${where} ORDER BY rowid`,
        id,
      )
      .map(({ head, base, version, ...comment }) => ({ ...comment, revision: { head, version, ...(base !== null && { base }) } }));
    const designs = this.#sql
      .all<Pick<DesignComment, "id" | "label" | "title" | "path" | "text"> & { target: string }>(`SELECT id, label, title, path, target, text FROM design_comments WHERE ${where} ORDER BY rowid`, id)
      .map(({ target, ...comment }) => ({ ...comment, target: JSON.parse(target) as CommentTarget }));
    if (passages.length + designs.length + code.length === 0) return [];
    const comments = [
      ...passages.map(({ id: commentId, entryId, quote, text: words }) => ({ id: commentId, quote: { entryId, text: quote }, text: words })),
      ...designs.map(({ id: commentId, label, target, text: words }) => ({ id: commentId, quote: { entryId: null, text: `Mockup ${label}: ${targetTrail(target)}` }, text: words })),
      ...code.map(({ id: commentId, excerpt, text: words }) => ({ id: commentId, quote: { entryId: null, text: excerpt }, text: words })),
    ];
    const typed = typedPartOf(withoutSelectedDesign(text), [...passages.map((comment) => renderMessage("", [comment])), ...designs.map(renderDesignComment), ...code.map((comment) => renderMessage("", [], [comment as CodeComment]))]);
    return typed === undefined ? comments : [...comments, { id: remark, quote: null, text: ownWords(typed) }];
  }

  #deliveries(where: string, ...values: string[]) {
    return this.#sql.all<Omit<Delivery, "comments"> & { comments: string }>(`SELECT ${columns} FROM memory_deliveries WHERE ${where} ORDER BY position`, ...values).map((row): Delivery => ({ ...row, comments: JSON.parse(row.comments) as ReviewComment[] }));
  }
}

/** What stands below the comments, in whatever order those are. Undefined if there is nothing, or nobody can say where it starts. */
function typedPartOf(text: string, comments: string[]) {
  const left = [...comments];
  let rest = text;
  while (left.length > 0) {
    const next = left.findIndex((comment) => rest.startsWith(comment));
    if (next === -1) return undefined;
    rest = rest.slice(left.splice(next, 1)[0]!.length).replace(/^\n\n/, "");
  }
  return rest.startsWith("---\n\n") ? rest.slice(5) : undefined;
}

/** The page that a request of the Studio is about. Its fence is longer than any in the page. */
const attachedPage = new RegExp(`${designPageIntro}(\`{3,})html\\n[^]*?\\n\\1(?=\\n|$)`);
/** An agent gave the mockup its title. */
const pageTitle = /^Change the mockup “.*?” \([A-Z]+\d+\): /;

/** Without what the Studio wrote around them. */
export function ownWords(message: string) {
  const text = withoutSelectedDesign(message);
  return Object.values(designRequest).some((request) => text.includes(request)) ? withoutDesignRequest(text.replace(attachedPage, "").replace(pageTitle, "")) : text;
}

export const withOwnWords = (entry: Entry): Entry => (entry.role === "user" ? { ...entry, text: ownWords(entry.text) } : entry);
