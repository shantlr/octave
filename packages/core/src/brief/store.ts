import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { emptyBrief, outlineOf, type AgentSelection, type Brief, type BriefOutline, type BriefType, type DesignDocument, type BriefDraft, type BriefRevision, type BriefSection, type BriefUpdate, type BriefWork, type DraftFailure, type DraftStatus, type Entry, type Idea, type RunStatus, type RunUsage, type SuggestionChoice, type UsageScope, type UsageSource } from "@octave/contracts";
import type { RunRates } from "../pricing/rates.ts";
import type { StoredUsage } from "../pricing/usage.ts";

const draftColumns = `id, discussion_id AS discussionId, status, failure, agent, effective_agent AS effectiveAgent, usage, input, base, proposal, research_incomplete AS researchIncomplete, dropped_items AS droppedItems, choices, started_at AS startedAt`;
const revisionColumns = `id, discussion_id AS discussionId, number, title, markdown, evidence, decisions, artifacts, approved_at AS approvedAt`;

const of = `WHERE discussion_id IN (SELECT value FROM json_each(?))`;
const listed = (ids: readonly string[] | undefined) => (ids ? [JSON.stringify(ids)] : []);

/** The brief tables of a profile. The connection belongs to the store of the core. */
export class BriefStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  save(discussionId: string, brief: Brief) {
    this.#run(`INSERT INTO briefs (discussion_id, content) VALUES (?, ?) ON CONFLICT (discussion_id) DO UPDATE SET content = excluded.content`, discussionId, JSON.stringify(brief));
  }

  find(discussionId: string): Brief | undefined {
    const [row] = this.#all(`SELECT content FROM briefs WHERE discussion_id = ?`, discussionId) as { content: string }[];
    return row && { ...emptyBrief, ...(JSON.parse(row.content) as Partial<Brief>) };
  }

  /** What the brief file had when Octave last read or wrote it. */
  fileDigest(discussionId: string) {
    return (this.#all(`SELECT file_digest AS digest FROM briefs WHERE discussion_id = ?`, discussionId)[0] as { digest: string | null } | undefined)?.digest ?? null;
  }

  /** The brief has to be saved already. */
  setFileDigest(discussionId: string, digest: string) {
    this.#run(`UPDATE briefs SET file_digest = ? WHERE discussion_id = ?`, digest, discussionId);
  }

  /** Extends the last change of this brief when the same run, or the person again, wrote it. */
  addUpdate({ id, discussionId, briefId, runId, author, updatedAt }: Omit<BriefUpdate, "isFirst" | "briefId"> & { briefId: string }, before: string, text: string): BriefUpdate {
    const last = this.#lastUpdate(discussionId, briefId);
    if (last && last.author === author && last.runId === runId) {
      this.#run(`UPDATE brief_updates SET text = ?, updated_at = ? WHERE id = ?`, text, updatedAt, last.id);
      return { ...last, updatedAt };
    }
    this.#run(`INSERT INTO brief_updates (id, discussion_id, outcome_id, run_id, author, before_text, text, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, discussionId, briefId, runId, author, before, text, updatedAt);
    return { id, discussionId, briefId, runId, author, isFirst: before === "", updatedAt };
  }

  #lastUpdate(discussionId: string, briefId: string) {
    return this.#updates(`WHERE discussion_id = ? AND outcome_id = ? ORDER BY rowid DESC LIMIT 1`, discussionId, briefId)[0];
  }

  /** Gives the changes of a single brief to the one that it became. */
  adoptUpdates(discussionId: string, briefId: string) {
    this.#run(`UPDATE brief_updates SET outcome_id = ? WHERE discussion_id = ? AND outcome_id IS NULL`, briefId, discussionId);
  }

  /** The last change of this brief, if the person made it and the brief was there. */
  lastEdit(discussionId: string, briefId: string) {
    const last = this.#lastUpdate(discussionId, briefId);
    return last?.author === "user" && !last.isFirst ? this.changes(last.id) : undefined;
  }

  changes(updateId: string) {
    return this.#all(`SELECT before_text AS before, text FROM brief_updates WHERE id = ?`, updateId)[0] as { before: string; text: string } | undefined;
  }

  addDraft({ id, discussionId, status, agent, input, base, startedAt }: BriefDraft) {
    this.#run(
      `INSERT INTO brief_drafts (id, discussion_id, status, agent, input, base, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      discussionId,
      status,
      JSON.stringify(agent),
      JSON.stringify(input),
      JSON.stringify(base),
      startedAt,
    );
  }

  findDraft(id: string) {
    return this.#drafts(`WHERE id = ?`, id)[0];
  }

  liveDrafts() {
    return this.#drafts(`WHERE status IN ('running', 'stopping')`);
  }

  setStatus(id: string, status: DraftStatus, failure: DraftFailure | null = null) {
    this.#run(`UPDATE brief_drafts SET status = ?, failure = ? WHERE id = ?`, status, failure, id);
  }

  setSource(id: string, source: UsageSource) {
    this.#run(`UPDATE brief_drafts SET source = ? WHERE id = ?`, source, id);
  }

  setEffectiveAgent(id: string, agent: AgentSelection) {
    this.#run(`UPDATE brief_drafts SET effective_agent = ? WHERE id = ?`, JSON.stringify(agent), id);
  }

  setUsage(id: string, usage: RunUsage, rates: RunRates | null) {
    this.#run(`UPDATE brief_drafts SET usage = ?, rates = ? WHERE id = ?`, JSON.stringify(usage), rates && JSON.stringify(rates), id);
  }

  setProposal(id: string, proposal: BriefDraft["proposal"], droppedItems: number, researchIncomplete: boolean) {
    this.#run(`UPDATE brief_drafts SET proposal = ?, dropped_items = ?, research_incomplete = ? WHERE id = ?`, JSON.stringify(proposal), droppedItems, Number(researchIncomplete), id);
  }

  setChoices(id: string, choices: Partial<Record<BriefSection, SuggestionChoice>>) {
    this.#run(`UPDATE brief_drafts SET choices = ? WHERE id = ?`, JSON.stringify(choices), id);
  }

  addRevision({ id, discussionId, number, title, markdown, evidence, decisions, artifacts, approvedAt }: BriefRevision, mockup: string | null) {
    this.#run(
      `INSERT INTO brief_revisions (id, discussion_id, number, title, markdown, evidence, decisions, artifacts, approved_at, mockup_html) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      discussionId,
      number,
      title,
      markdown,
      JSON.stringify(evidence),
      JSON.stringify(decisions),
      JSON.stringify(artifacts),
      approvedAt,
      mockup,
    );
  }

  addPage(briefId: string, page: DesignDocument) {
    this.#run("INSERT INTO brief_pages VALUES (?, ?, ?)", briefId, page.id, JSON.stringify(page));
  }

  page(briefId: string, designId: string) {
    const row = this.#all("SELECT document FROM brief_pages WHERE brief_id = ? AND design_id = ?", briefId, designId)[0] as { document: string } | undefined;
    return row && JSON.parse(row.document) as DesignDocument;
  }

  mockup(id: string) {
    const row = this.#all("SELECT mockup_html FROM brief_revisions WHERE id = ?", id)[0] as { mockup_html: string | null };
    return row.mockup_html;
  }

  findRevision(id: string) {
    return this.#revisions(`WHERE id = ?`, id)[0];
  }

  nextNumber(discussionId: string) {
    return (this.#all(`SELECT coalesce(max(number), 0) + 1 AS next FROM brief_revisions WHERE discussion_id = ?`, discussionId)[0] as { next: number }).next;
  }

  /** In order, with the state of the exchange that each message belongs to. */
  messages(discussionId: string) {
    return this.#all(
      `SELECT entries.id, entries.discussion_id AS discussionId, entries.run_id AS runId, entries.role, entries.text, runs.status AS runStatus
       FROM entries JOIN runs ON runs.id = entries.run_id WHERE entries.discussion_id = ? ORDER BY entries.position`,
      discussionId,
    ) as (Entry & { runStatus: RunStatus })[];
  }

  /** Notes of the home project that still exist, in the order they were written. */
  notes(discussionId: string, ids: readonly string[]) {
    return this.#all(
      `SELECT id, text FROM ideas WHERE removed_at IS NULL AND project_id = (SELECT home_project_id FROM discussions WHERE id = ?) AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
      discussionId,
      JSON.stringify(ids),
    ) as Pick<Idea, "id" | "text">[];
  }

  /** Each finished request once. It has a session of its own, so its quote is never shared. */
  usageRecords(scope: UsageScope | { draftId: string }): StoredUsage[] {
    const [where, value] =
      scope === "everything" ? ["1 = 1"]
      : "draftId" in scope ? ["id = ?", scope.draftId]
      : "discussionId" in scope ? ["discussion_id = ?", scope.discussionId]
      : ["discussion_id IN (SELECT id FROM discussions WHERE home_project_id = ?1 UNION SELECT discussion_id FROM discussion_links WHERE project_id = ?1)", scope.projectId];
    const rows = this.#all(
      `SELECT discussion_id AS discussionId, CAST(round(unixepoch(started_at, 'subsec') * 1000) AS INTEGER) AS startedMs, id AS runId, json_extract(agent, '$.backendId') AS backendId, source, usage, rates FROM brief_drafts WHERE status NOT IN ('running', 'stopping') AND ${where} ORDER BY rowid`,
      ...(value === undefined ? [] : [value]),
    ) as { discussionId: string; startedMs: number | null; runId: string; backendId: string; source: UsageSource | null; usage: string | null; rates: string | null }[];
    return rows.map(({ usage, rates, ...row }) => ({ ...row, usage: parse<RunUsage>(usage), rates: parse<RunRates>(rates), turnInSession: 1, previousQuoteUsd: null }));
  }

  /** The branch of every plan. The rest of the briefs stays unread. */
  plannedBranches() {
    return this.#all(`SELECT discussion_id AS discussionId, content ->> '$.plan.branch' AS branch FROM briefs WHERE content ->> '$.plan.branch' IS NOT NULL ORDER BY rowid`) as { discussionId: string; branch: string }[];
  }

  /** Approved ones of a discussion, oldest first. */
  revisions(discussionId: string) {
    return this.#revisions(`WHERE discussion_id = ?`, discussionId);
  }

  /**
   * How far the briefs of these discussions are, and `null` where that cannot be read. SQLite looks at the texts of a plan, and none of them leaves it.
   * Only a discussion from before there were plans is read whole, until somebody opens it.
   */
  outlines(discussionIds: readonly string[]): Record<string, BriefOutline | null> {
    const ids = JSON.stringify(discussionIds);
    const isOwn = `discussion_id IN (SELECT value FROM json_each(?))`;
    const kinds = this.#all(
      `SELECT discussion_id AS id, CASE WHEN NOT json_valid(content) THEN NULL ELSE json_extract(content, '$.plan.outcomes') IS NOT NULL END AS hasPlan FROM briefs WHERE ${isOwn}
       UNION SELECT discussion_id, 0 FROM brief_revisions WHERE ${isOwn} AND discussion_id NOT IN (SELECT discussion_id FROM briefs)`,
      ids, ids,
    ) as { id: string; hasPlan: number | null }[];
    const planned = JSON.stringify(kinds.filter(({ hasPlan }) => hasPlan === 1).map(({ id }) => id));
    const ofPlan = (field: string) => `json_extract(content, '$.plan.history."' || (node.value ->> '$.id') || '".${field}')`;
    const outcomes = this.#all(
      `SELECT discussion_id AS discussionId, node.value ->> '$.id' AS id, node.value ->> '$.type' AS type, node.value ->> '$.title' AS title, node.value -> '$.requires' AS requires,
         ${ofPlan("originalRevision")} AS original, ${ofPlan("earlier")} AS earlier
       FROM briefs, json_each(content, '$.plan.outcomes') AS node WHERE ${isOwn} ORDER BY briefs.rowid, node.key`,
      planned,
    ) as { discussionId: string; id: string; type: BriefType | null; title: string; requires: string; original: string | null; earlier: string | null }[];
    const revisions = this.#all(
      `SELECT discussion_id AS discussionId, id, (SELECT item.value ->> '$.id' FROM json_each(artifacts) AS item WHERE item.value ->> '$.kind' = 'outcome' ORDER BY item.key LIMIT 1) AS outcome
       FROM brief_revisions WHERE ${isOwn} ORDER BY rowid`,
      planned,
    ) as { discussionId: string; id: string; outcome: string | null }[];
    return Object.fromEntries(kinds.flatMap(({ id: discussionId, hasPlan }): [string, BriefOutline | null][] => {
      if (hasPlan === null) return [[discussionId, null]];
      if (hasPlan === 0) {
        try {
          const outline = outlineOf(this.find(discussionId), this.single(discussionId));
          return outline ? [[discussionId, outline]] : [];
        } catch {
          return [[discussionId, null]];
        }
      }
      const approved = revisions.filter((revision) => revision.discussionId === discussionId);
      return [[discussionId, {
        outcomes: outcomes.filter((node) => node.discussionId === discussionId).map(({ id, type, title, requires, original, earlier }) => {
          const older = parse<string[]>(earlier) ?? [];
          return { id, ...(type && { type }), title, requires: JSON.parse(requires) as string[], revisionIds: approved.filter((revision) => revision.outcome === id || revision.id === original || older.includes(revision.id)).map((revision) => revision.id) };
        }),
      }]];
    }));
  }

  /** What decides how a discussion from before there were plans gets one. */
  single(discussionId: string) {
    const [row] = this.#all(`SELECT title FROM discussions WHERE id = ?`, discussionId) as { title: string }[];
    const works = this.#all(
      `SELECT scope ->> '$.revisionId' AS id FROM implementations AS i WHERE planning_discussion_id = ? AND scope ->> '$.type' = 'brief'
         AND (SELECT kind FROM memory_lifecycle_events WHERE implementation_id = i.id AND kind IN ('dropped', 'resumed') ORDER BY id DESC LIMIT 1) IS NOT 'dropped'`, discussionId) as { id: string }[];
    return { title: row?.title ?? "", revisions: this.revisions(discussionId), launched: new Set(works.map(({ id }) => id)) };
  }

  /** In which of them a brief is being drafted. */
  drafting() {
    return (this.#all(`SELECT DISTINCT discussion_id AS id FROM brief_drafts WHERE status IN ('running', 'stopping')`) as { id: string }[]).map(({ id }) => id);
  }

  /** Briefs from before a field existed get its empty value. Of these discussions, or of all. */
  briefs(ids?: readonly string[]): Record<string, Brief> {
    const rows = this.#all(`SELECT discussion_id AS discussionId, content FROM briefs ${ids ? of : ""}`, ...listed(ids)) as { discussionId: string; content: string }[];
    return Object.fromEntries(rows.map(({ discussionId, content }) => [discussionId, { ...emptyBrief, ...(JSON.parse(content) as Partial<Brief>) }]));
  }

  /** Of these discussions, or of all. */
  snapshot(ids?: readonly string[]): BriefWork {
    return {
      updates: this.#updates(`${ids ? of : ""} ORDER BY rowid`, ...listed(ids)),
      drafts: this.#drafts(`WHERE rowid IN (SELECT max(rowid) FROM brief_drafts GROUP BY discussion_id UNION SELECT max(rowid) FROM brief_drafts WHERE proposal IS NOT NULL GROUP BY discussion_id) ${ids ? of.replace("WHERE", "AND") : ""}`, ...listed(ids)),
      revisions: this.#revisions(ids ? of : "", ...listed(ids)),
    };
  }

  #updates(rest: string, ...values: SQLInputValue[]) {
    const rows = this.#all(`SELECT id, discussion_id AS discussionId, outcome_id AS briefId, run_id AS runId, author, before_text = '' AS isFirst, updated_at AS updatedAt FROM brief_updates ${rest}`, ...values) as (Omit<BriefUpdate, "isFirst" | "briefId"> & { isFirst: number; briefId: string | null })[];
    return rows.map(({ briefId, ...row }): BriefUpdate => ({ ...row, ...(briefId !== null && { briefId }), isFirst: row.isFirst === 1 }));
  }

  #drafts(where: string, ...values: SQLInputValue[]) {
    const rows = this.#all(`SELECT ${draftColumns} FROM brief_drafts ${where} ORDER BY rowid`, ...values) as ({ researchIncomplete: number } & Pick<BriefDraft, "id" | "discussionId" | "status" | "failure" | "droppedItems" | "startedAt"> & Record<"agent" | "input" | "base" | "choices", string> & Record<"effectiveAgent" | "usage" | "proposal", string | null>)[];
    return rows.map(
      ({ agent, effectiveAgent, usage, input, base, proposal, choices, researchIncomplete, ...row }): BriefDraft => ({
        ...row,
        ...(researchIncomplete && { researchIncomplete: true }),
        agent: JSON.parse(agent) as AgentSelection,
        effectiveAgent: parse(effectiveAgent),
        usage: parse(usage),
        input: JSON.parse(input) as BriefDraft["input"],
        base: JSON.parse(base) as BriefDraft["base"],
        proposal: parse(proposal),
        choices: JSON.parse(choices) as BriefDraft["choices"],
      }),
    );
  }

  #revisions(where = "", ...values: SQLInputValue[]) {
    const rows = this.#all(`SELECT ${revisionColumns} FROM brief_revisions ${where} ORDER BY rowid`, ...values) as (Omit<BriefRevision, "evidence" | "decisions" | "artifacts"> & Record<"evidence" | "decisions" | "artifacts", string>)[];
    return rows.map(
      ({ evidence, decisions, artifacts, ...row }): BriefRevision => ({
        ...row,
        evidence: JSON.parse(evidence) as BriefRevision["evidence"],
        decisions: JSON.parse(decisions) as BriefRevision["decisions"],
        artifacts: JSON.parse(artifacts) as BriefRevision["artifacts"],
      }),
    );
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    this.#database.prepare(sql).run(...values);
  }

  #all(sql: string, ...values: SQLInputValue[]): unknown[] {
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row }));
  }
}

const parse = <Value>(text: string | null) => (text === null ? null : (JSON.parse(text) as Value));
