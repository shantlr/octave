import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { studioWidths, type DesignApproval, type DesignDirection, type DesignRevision, type DesignsSnapshot } from "@octave/contracts";

type RevisionRow = Omit<DesignRevision, "source"> & { sourceKind: DesignRevision["source"]["kind"]; entryId: string | null; block: number | null };

const revisions = `
  SELECT revision.id, direction_id AS directionId, discussion_id AS discussionId, number, parent_id AS parentId, title, source_kind AS sourceKind, source_entry_id AS entryId, source_block AS block, created_at AS createdAt
  FROM design_revisions AS revision JOIN design_directions AS direction ON direction.id = direction_id`;
const approvals = `
  SELECT approval.id, discussion_id AS discussionId, revision_id AS revisionId, after_run_id AS afterRunId, approval.created_at AS createdAt
  FROM design_approvals AS approval JOIN design_revisions AS revision ON revision.id = revision_id JOIN design_directions AS direction ON direction.id = direction_id`;

/** The Studio tables of a profile. The connection belongs to the store of the core. */
export class DesignStore {
  readonly #database: DatabaseSync;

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

  find(id: string) {
    return this.#revisions(`WHERE revision.id = ?`, id)[0];
  }

  findBlock(entryId: string, block: number) {
    return this.#revisions(`WHERE source_entry_id = ? AND source_block = ?`, entryId, block)[0];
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

  lastApproval(discussionId: string) {
    return this.#all(`${approvals} WHERE discussion_id = ? ORDER BY approval.rowid DESC LIMIT 1`, discussionId)[0] as DesignApproval | undefined;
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

  snapshot(): DesignsSnapshot {
    const [settings] = this.#all(`SELECT pane_width AS paneWidth FROM design_settings`) as { paneWidth: number }[];
    return {
      directions: this.#all(`SELECT id, discussion_id AS discussionId, position FROM design_directions ORDER BY rowid`) as DesignDirection[],
      revisions: this.#revisions(``),
      approvals: this.#all(`${approvals} ORDER BY approval.rowid`) as DesignApproval[],
      paneWidth: settings?.paneWidth ?? studioWidths.initial,
    };
  }

  #revisions(where: string, ...values: SQLInputValue[]) {
    const rows = this.#all(`${revisions} ${where} ORDER BY revision.rowid`, ...values) as RevisionRow[];
    return rows.map(({ sourceKind, entryId, block, ...row }): DesignRevision => ({ ...row, source: sourceKind === "reply" ? { kind: "reply", entryId: entryId!, block: block! } : { kind: sourceKind } }));
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    this.#database.prepare(sql).run(...values);
  }

  #all(sql: string, ...values: SQLInputValue[]): unknown[] {
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row }));
  }
}
