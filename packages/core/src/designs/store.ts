import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { studioWidths, type DesignApproval, type DesignDirection, type DesignRevision, type DesignsSnapshot, type DiscussionDesigns, type PhoneSize, type QuestionPaneSide, type ReviewedDesign, type StudioMap, type TweakCommit, type TweakSettings } from "@octave/contracts";

/** When the person decided about a mockup. What they had written before that is no new feedback. */
interface PersonChoice {
  /** The last entry of any discussion at that time. */
  after: number;
  /** Messages that were on their way to an agent. */
  waiting: string[];
}

type RevisionRow = { aboutJson: string | null; namedJson: string | null; setAside: number; membershipJson: string | null; flowJson: string | null; tweakJson: string | null; orderJson: string | null; groupId: string | null; tried: string | null; path: string | null; digest: string | null } & Omit<DesignRevision, "source"> & { sourceKind: DesignRevision["source"]["kind"]; entryId: string | null; block: number | null };

const revisions = `
  SELECT about AS aboutJson, named AS namedJson, membership AS membershipJson, screen AS groupId, flows AS flowJson, tweaks AS tweakJson, orders AS orderJson, trial AS tried, is_set_aside AS setAside, studio_path AS path, studio_digest AS digest, revision.id, direction_id AS directionId, discussion_id AS discussionId, number, parent_id AS parentId, title, source_kind AS sourceKind, source_entry_id AS entryId, source_block AS block, created_at AS createdAt
  FROM design_revisions AS revision JOIN design_directions AS direction ON direction.id = direction_id`;
const approvals = `
  SELECT approval.ended, approval.id, discussion_id AS discussionId, revision_id AS revisionId, after_run_id AS afterRunId, approval.created_at AS createdAt
  FROM design_approvals AS approval JOIN design_revisions AS revision ON revision.id = revision_id JOIN design_directions AS direction ON direction.id = direction_id`;

/** The Studio tables of a profile. The connection belongs to the store of the core. */
export class DesignStore {
  readonly #database: DatabaseSync;
  readonly invalid = new Map<string, string[]>();

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  addDirection({ id, discussionId, position }: DesignDirection) {
    this.#run(`INSERT INTO design_directions (id, discussion_id, position) VALUES (?, ?, ?)`, id, discussionId, position);
  }

  directions(discussionId: string) {
    return this.#all(`SELECT id, discussion_id AS discussionId, position FROM design_directions WHERE discussion_id = ? ORDER BY position`, discussionId) as DesignDirection[];
  }

  add({ id, directionId, number, parentId, title, source, createdAt }: DesignRevision, html: string) {
    const [entryId, block] = source.kind === "reply" ? [source.entryId, source.block] : [null, null];
    this.#run(
      `INSERT INTO design_revisions (id, direction_id, number, parent_id, title, html, source_kind, source_entry_id, source_block, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      directionId,
      number,
      parentId,
      title,
      html,
      source.kind,
      entryId,
      block,
      createdAt,
    );
  }

  organize(direction: string, field: "screen" | "orders" | "trial" | "membership", value: string) {
    this.#run(`UPDATE design_directions SET ${field} = ? WHERE id = ?`, value, direction);
  }

  setAsideByPerson(id: string, isSetAside: boolean, discussionIds: readonly string[]) {
    const [last] = this.#all(`SELECT coalesce(max(position), 0) AS position FROM entries`) as { position: number }[];
    const waiting = this.#all(`SELECT id FROM steers WHERE status IN ('pending', 'queued', 'uncertain') AND resolution IS NULL AND discussion_id IN (SELECT value FROM json_each(?))`, JSON.stringify(discussionIds)) as { id: string }[];
    const choice: PersonChoice = { after: last!.position, waiting: waiting.map((steer) => steer.id) };
    this.#run("UPDATE design_revisions SET is_set_aside = ?, person_choice = ? WHERE id = ?", Number(isSetAside), JSON.stringify(choice), id);
  }

  setAsideByAgent(id: string, isSetAside: boolean) {
    this.#run("UPDATE design_revisions SET is_set_aside = ?, person_choice = NULL WHERE id = ?", Number(isSetAside), id);
  }

  personChoice(id: string) {
    const [row] = this.#all("SELECT person_choice AS choice FROM design_revisions WHERE id = ?", id) as { choice: string | null }[];
    return row?.choice ? (JSON.parse(row.choice) as PersonChoice) : undefined;
  }

  /** What the person wrote after the choice, and an agent of this discussion has read. */
  messagesSince(discussionId: string, { after, waiting }: PersonChoice) {
    const rows = this.#all(
      `SELECT entries.text FROM entries JOIN runs ON runs.id = run_id
       WHERE entries.discussion_id = ? AND role = 'user' AND position > ?
         AND iif(entries.id = runs.id || '-request', submission_id, replace(entries.id, '-message', '')) NOT IN (SELECT value FROM json_each(?))`,
      discussionId, after, JSON.stringify(waiting),
    ) as { text: string }[];
    return rows.map(({ text }) => text);
  }

  endApproval(id: string, reason: "removed" | "replaced") {
    this.#run("UPDATE design_approvals SET ended = ? WHERE id = ?", reason, id);
  }

  refresh(id: string, title: string, html: string, path: string, digest: string, { flows, tweaks, about, named }: Pick<DesignRevision, "flows" | "tweaks" | "about" | "named"> = {}) {
    if (this.find(id)?.studio?.digest !== digest) this.#keepReviewed(id);
    const json = (value: unknown) => (value ? JSON.stringify(value) : null);
    this.#run("UPDATE design_revisions SET title = ?, html = ?, studio_path = ?, studio_digest = ?, flows = ?, tweaks = ?, about = ?, named = ? WHERE id = ?", title, html, path, digest, json(flows), json(tweaks), json(about), json(named), id);
  }

  /** Before the page changes or goes away. What the person last saw is what a review compares with. */
  #keepReviewed(id: string) {
    this.#run("UPDATE design_reviews SET html = (SELECT html FROM design_revisions WHERE id = revision_id) WHERE revision_id = ? AND html IS NULL", id);
  }

  /** The person has seen the revision and everything that it replaced. */
  review({ id, directionId, number }: DesignRevision) {
    this.#run(
      `INSERT INTO design_reviews (revision_id, direction_id, number, digest, title)
         SELECT id, direction_id, number, studio_digest, title FROM design_revisions WHERE direction_id = ? AND number <= ?
       ON CONFLICT (revision_id) DO UPDATE SET direction_id = excluded.direction_id, number = excluded.number, digest = excluded.digest, title = excluded.title, html = NULL`,
      directionId,
      number,
    );
    this.#run("UPDATE design_revisions SET named = NULL WHERE direction_id = ? AND number <= (SELECT number FROM design_revisions WHERE id = ?)", directionId, id);
  }

  /** The page becomes new to the person again. */
  forgetReview(id: string) {
    this.#run("DELETE FROM design_reviews WHERE revision_id = ?", id);
  }

  reviewed(id: string) {
    return this.#all("SELECT revision_id AS revisionId, direction_id AS directionId, number, digest, title FROM design_reviews WHERE revision_id = ?", id)[0] as ReviewedDesign | undefined;
  }

  /** The page as it was at the last review. */
  reviewedHtml(id: string) {
    return (this.#all("SELECT coalesce(html, (SELECT html FROM design_revisions WHERE id = revision_id)) AS html FROM design_reviews WHERE revision_id = ?", id)[0] as { html: string | null } | undefined)?.html ?? undefined;
  }

  /** The person tried this direction in the flow, so its next version goes on there. */
  followTrial(directionId: string, id: string) {
    this.#run("UPDATE design_directions SET trial = ? WHERE trial IN (SELECT id FROM design_revisions WHERE direction_id = ?)", id, directionId);
  }

  /** Returns whether it is another one than before. */
  saveMap(discussionId: string, map: StudioMap | null) {
    if (!map) return this.#all("DELETE FROM studio_maps WHERE discussion_id = ? RETURNING 1", discussionId).length > 0;
    return this.#all("INSERT INTO studio_maps (discussion_id, map) VALUES (?, ?) ON CONFLICT (discussion_id) DO UPDATE SET map = excluded.map WHERE map IS NOT excluded.map RETURNING 1", discussionId, JSON.stringify(map)).length > 0;
  }

  map(discussionId: string) {
    const [row] = this.#all("SELECT map FROM studio_maps WHERE discussion_id = ?", discussionId) as { map: string }[];
    return row && (JSON.parse(row.map) as StudioMap);
  }

  answer(discussionId: string, question: string) {
    this.#run("INSERT INTO answered_questions (discussion_id, question) VALUES (?, ?) ON CONFLICT DO NOTHING", discussionId, question);
  }

  workspaceRevisions(discussionId: string) {
    return this.#revisions("WHERE discussion_id = ? AND studio_path IS NOT NULL", discussionId);
  }

  move(id: string, parent: string | null, direction: string, number: number) {
    this.#run("UPDATE design_revisions SET parent_id = ?, direction_id = ?, number = ? WHERE id = ?", parent, direction, number, id);
    this.#run("UPDATE design_reviews SET direction_id = ?, number = ? WHERE revision_id = ?", direction, number, id);
  }

  remove(id: string) {
    this.#keepReviewed(id);
    this.#run("UPDATE design_revisions SET parent_id = NULL WHERE parent_id = ?", id);
    this.#run("DELETE FROM design_approvals WHERE revision_id = ?", id);
    this.#run("DELETE FROM design_revisions WHERE id = ? AND studio_path IS NOT NULL", id);
  }

  pruneDirections(discussionId: string) {
    this.#run("DELETE FROM design_directions WHERE discussion_id = ? AND NOT EXISTS (SELECT 1 FROM design_revisions WHERE direction_id = design_directions.id)", discussionId);
  }

  nextPosition(discussionId: string) {
    return (this.directions(discussionId).at(-1)?.position ?? -1) + 1;
  }

  find(id: string) {
    return this.#revisions(`WHERE revision.id = ?`, id)[0];
  }

  html(id: string) {
    return (this.#all(`SELECT html FROM design_revisions WHERE id = ?`, id)[0] as { html: string } | undefined)?.html;
  }

  lastNumber(directionId: string) {
    return (this.#all(`SELECT coalesce(max(number), 0) AS number FROM design_revisions WHERE direction_id = ?`, directionId)[0] as { number: number }).number;
  }

  approve({ id, revisionId, afterRunId, createdAt }: DesignApproval) {
    this.#run(`INSERT INTO design_approvals (id, revision_id, after_run_id, created_at) VALUES (?, ?, ?, ?)`, id, revisionId, afterRunId, createdAt);
  }

  findApproval(id: string) {
    return this.#all(`${approvals} WHERE approval.id = ?`, id)[0] as DesignApproval | undefined;
  }

  isApproved(revisionId: string) {
    return this.#all("SELECT 1 FROM design_approvals WHERE revision_id = ? AND ended IS NULL LIMIT 1", revisionId).length > 0;
  }

  wasApproved(revisionId: string) {
    return this.#all(`SELECT 1 FROM design_approvals WHERE revision_id = ? LIMIT 1`, revisionId).length > 0;
  }

  lastRunId(discussionId: string) {
    return (this.#all(`SELECT id FROM runs WHERE discussion_id = ? ORDER BY rowid DESC LIMIT 1`, discussionId)[0] as { id: string } | undefined)?.id ?? null;
  }

  savePaneWidth(width: number) {
    this.#run(`INSERT INTO design_settings (only_row, pane_width) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET pane_width = excluded.pane_width`, width);
  }

  saveQuestionPane(side: QuestionPaneSide, size: number) {
    this.#run(`INSERT INTO question_pane_sizes (side, size) VALUES (?, ?) ON CONFLICT (side) DO UPDATE SET size = excluded.size`, side, size);
  }

  phoneSizes() {
    return this.#all(`SELECT id, name, width, height FROM phone_sizes ORDER BY rowid DESC`) as PhoneSize[];
  }

  savePhoneSize({ id, name, width, height }: PhoneSize) {
    this.#run(`INSERT INTO phone_sizes (id, name, width, height) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, width = excluded.width, height = excluded.height`, id, name, width, height);
  }

  removePhoneSize(id: string) {
    this.#run(`DELETE FROM phone_sizes WHERE id = ?`, id);
  }

  recordChange(runId: string, revisionId: string, created: boolean) {
    // A watcher may see several saves before the final scan. Keep the first classification.
    this.#run(`INSERT INTO reply_designs VALUES (?, ?, ?) ON CONFLICT DO NOTHING`, runId, revisionId, created ? "Created" : "Updated");
  }

  /** Belongs into the change that saves its message. `steerId` while that message can still come back unread. */
  commit({ revisionId, part, settings }: TweakCommit, steerId: string | null) {
    this.#run(`INSERT INTO design_commits (revision_id, part, settings, steer_id) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`, revisionId, part, JSON.stringify(settings), steerId);
  }

  isCommitted(revisionId: string, part: string) {
    return this.#all(`SELECT 1 FROM design_commits WHERE revision_id = ? AND part = ?`, revisionId, part).length > 0;
  }

  /** The person can adjust these parts again, unless another message takes them over. */
  releaseCommits(steerId: string) {
    return this.#commits(this.#all(`DELETE FROM design_commits WHERE steer_id = ? RETURNING revision_id AS revisionId, part, settings`, steerId));
  }

  #commits(rows: unknown[]) {
    return (rows as (Omit<TweakCommit, "settings"> & { settings: string })[]).map((row): TweakCommit => ({ ...row, settings: JSON.parse(row.settings) as TweakSettings }));
  }

  /** Of these discussions, or of all. */
  snapshot(ids?: readonly string[]): DesignsSnapshot {
    return { ...this.#of(ids), ...this.#settings() };
  }

  of(discussionId: string): DiscussionDesigns {
    return this.#of([discussionId]);
  }

  /** The same for every discussion. */
  #settings(): Pick<DesignsSnapshot, "paneWidth" | "questionPane"> {
    const [settings] = this.#all(`SELECT pane_width AS paneWidth FROM design_settings`) as { paneWidth: number }[];
    return {
      paneWidth: settings?.paneWidth ?? studioWidths.initial,
      questionPane: Object.fromEntries((this.#all(`SELECT side, size FROM question_pane_sizes`) as { side: QuestionPaneSide; size: number }[]).map(({ side, size }) => [side, size])),
    };
  }

  #of(ids: readonly string[] | undefined): DiscussionDesigns {
    const values = ids ? [JSON.stringify(ids)] : [];
    const where = (condition: string) => (ids ? `WHERE ${condition}` : "");
    const isOwn = "discussion_id IN (SELECT value FROM json_each(?))";
    const isOwnDirection = `direction_id IN (SELECT id FROM design_directions WHERE ${isOwn})`;
    const isOwnRevision = `revision_id IN (SELECT id FROM design_revisions WHERE ${isOwnDirection})`;
    const invalid = [...this.invalid].filter(([id]) => !ids || ids.includes(id));
    return {
      replyDesigns: this.#all(`SELECT run_id AS runId, revision_id AS revisionId, change FROM reply_designs ${where(isOwnRevision)} ORDER BY rowid`, ...values) as NonNullable<DesignsSnapshot["replyDesigns"]>,
      directions: this.#all(`SELECT id, discussion_id AS discussionId, position FROM design_directions ${where(isOwn)} ORDER BY rowid`, ...values) as DesignDirection[],
      revisions: this.#revisions(where(isOwn), ...values),
      approvals: this.#all(`${approvals} ${where(isOwn)} ORDER BY approval.rowid`, ...values) as DesignApproval[],
      ...(invalid.length && { invalidStudioPaths: Object.fromEntries(invalid) }),
      commits: this.#commits(this.#all(`SELECT revision_id AS revisionId, part, settings FROM design_commits ${where(isOwnRevision)} ORDER BY rowid`, ...values)),
      reviewed: this.#all(`SELECT revision_id AS revisionId, direction_id AS directionId, number, digest, title FROM design_reviews ${where(isOwnDirection)} ORDER BY rowid`, ...values) as ReviewedDesign[],
      maps: Object.fromEntries((this.#all(`SELECT discussion_id AS id, map FROM studio_maps ${where(isOwn)}`, ...values) as { id: string; map: string }[]).map(({ id, map }) => [id, JSON.parse(map) as StudioMap])),
      answered: this.#all(`SELECT discussion_id AS discussionId, question FROM answered_questions ${where(isOwn)} ORDER BY rowid`, ...values) as { discussionId: string; question: string }[],
    };
  }

  #revisions(where: string, ...values: SQLInputValue[]) {
    const rows = this.#all(`${revisions} ${where} ORDER BY revision.rowid`, ...values) as RevisionRow[];
    return rows.map(({ aboutJson, namedJson, membershipJson, flowJson, tweakJson, orderJson, groupId, tried, setAside, sourceKind, entryId, block, path, digest, ...row }): DesignRevision => ({ ...row, ...(aboutJson && { about: JSON.parse(aboutJson) }), ...(namedJson && namedJson !== "[]" && { named: JSON.parse(namedJson) }), ...(membershipJson && { membership: JSON.parse(membershipJson) }), ...(flowJson && { flows: JSON.parse(flowJson) }), ...(tweakJson && { tweaks: JSON.parse(tweakJson) }), ...(orderJson && { orders: JSON.parse(orderJson) }), ...(groupId && { screen: groupId }), ...(tried && { trial: tried }), ...(setAside === 1 && { isSetAside: true as const }), ...(path && digest && { studio: { path, digest } }), source: sourceKind === "reply" ? { kind: "reply", entryId: entryId!, block: block! } : { kind: sourceKind } }));
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    this.#database.prepare(sql).run(...values);
  }

  #all(sql: string, ...values: SQLInputValue[]): unknown[] {
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row }));
  }
}
