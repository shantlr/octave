import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ideaPaneWidths, type Entry, type Idea, type IdeaLink, type IdeasSnapshot, type IdeaSuggestion } from "@octave/contracts";

const ideaColumns = `id, project_id AS projectId, text, sources, created_at AS createdAt, removed_at IS NOT NULL AS isRemoved`;
const suggestionColumns = `id, project_id AS projectId, text, sources, status`;
const entryColumns = `entries.id, entries.discussion_id AS discussionId, entries.run_id AS runId, entries.role, entries.text`;
/** A reply that is still growing is read when it is finished. */
const unread = `entries.id NOT IN (SELECT entry_id FROM idea_scans) AND runs.status NOT IN ('streaming', 'waiting', 'stopping')`;

/** The Ideas tables of a profile. The connection belongs to the store of the core. */
export class IdeaStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  add({ id, projectId, text, sources, createdAt }: Idea) {
    this.#run(`INSERT INTO ideas (id, project_id, text, sources, created_at) VALUES (?, ?, ?, ?, ?)`, id, projectId, text, JSON.stringify(sources), createdAt);
  }

  find(id: string) {
    return this.#ideas(`WHERE id = ?`, id)[0];
  }

  evidence(project: string, discussion: string | null, quote: string, entryId:string|null = null) {
    const matches = this.#all(`SELECT ${entryColumns} FROM entries JOIN discussions d ON d.id = entries.discussion_id
      WHERE d.home_project_id = ? AND d.octie IS NULL AND (? IS NULL OR d.id = ?)
        AND (? IS NULL OR entries.id = ?) AND instr(entries.text, ?) > 0 LIMIT 2`,
      project, discussion, discussion, entryId, entryId, quote) as Entry[];
    return matches.length === 1 ? matches[0] : undefined;
  }

  suggestionsOf(project: string) {
    return this.#suggestions("WHERE project_id = ? AND status <> 'saved'", project);
  }

  setSources(id: string, sources: Idea["sources"]) {
    this.#run("UPDATE ideas SET sources = ? WHERE id = ?", JSON.stringify(sources), id);
  }

  setText(id: string, text: string) {
    this.#run(`UPDATE ideas SET text = ? WHERE id = ?`, text, id);
  }

  setRemovedAt(id: string, removedAt: string | null) {
    this.#run(`UPDATE ideas SET removed_at = ? WHERE id = ?`, removedAt, id);
  }

  /** With files that only an Undo still needs. */
  removedWithFiles() {
    return this.#ideas(`WHERE removed_at IS NOT NULL AND instr(text, '.octave/attachments/')`);
  }

  /** Also the removed ones. */
  ofProject(projectId: string) {
    return this.#ideas(`WHERE project_id = ?`, projectId);
  }

  link({ ideaId, discussionId }: IdeaLink) {
    this.#run(`INSERT INTO idea_links (idea_id, discussion_id) VALUES (?, ?)`, ideaId, discussionId);
  }

  hasLink({ ideaId, discussionId }: IdeaLink) {
    return this.#all(`SELECT 1 FROM idea_links WHERE idea_id = ? AND discussion_id = ?`, ideaId, discussionId).length > 0;
  }

  addSuggestion({ id, projectId, text, sources, status }: IdeaSuggestion, topic: string) {
    this.#run(`INSERT INTO idea_suggestions (id, project_id, topic, text, sources, status) VALUES (?, ?, ?, ?, ?, ?)`, id, projectId, topic, text, JSON.stringify(sources), status);
  }

  findSuggestion(id: string) {
    return this.#suggestions(`WHERE id = ?`, id)[0];
  }

  findTopic(projectId: string, topic: string) {
    return this.#suggestions(`WHERE project_id = ? AND topic = ?`, projectId, topic)[0];
  }

  updateSuggestion({ id, text, sources, status }: IdeaSuggestion) {
    this.#run(`UPDATE idea_suggestions SET text = ?, sources = ?, status = ? WHERE id = ?`, text, JSON.stringify(sources), status, id);
  }

  /** A note that was saved by hand made this suggestion unnecessary, for as long as the note is there. */
  settle(suggestionId: string, ideaId: string | null) {
    this.#run(`UPDATE idea_suggestions SET settled_by = ? WHERE id = ?`, ideaId, suggestionId);
  }

  settledBy(ideaId: string) {
    return this.#suggestions(`WHERE settled_by = ?`, ideaId);
  }

  unreadOf(runId: string) {
    return this.#all(`SELECT ${entryColumns} FROM entries JOIN runs ON runs.id = entries.run_id WHERE entries.run_id = ? AND ${unread} ORDER BY entries.position`, runId) as Entry[];
  }

  unread() {
    return this.#all(`SELECT ${entryColumns} FROM entries JOIN runs ON runs.id = entries.run_id WHERE ${unread} ORDER BY entries.position`) as Entry[];
  }

  previous({ id, discussionId }: Entry) {
    return this.#all(`SELECT ${entryColumns} FROM entries WHERE discussion_id = ? AND position < (SELECT position FROM entries WHERE id = ?) ORDER BY position DESC LIMIT 1`, discussionId, id)[0] as Entry | undefined;
  }

  /** Returns false when it was read before. */
  markRead(entryId: string) {
    return this.#run(`INSERT INTO idea_scans (entry_id) VALUES (?) ON CONFLICT (entry_id) DO NOTHING`, entryId) > 0;
  }

  isStartedFromIdea(discussionId: string) {
    return this.#all(`SELECT 1 FROM idea_links WHERE discussion_id = ? LIMIT 1`, discussionId).length > 0;
  }

  savePaneWidth(width: number) {
    this.#run(`INSERT INTO idea_settings (only_row, pane_width) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET pane_width = excluded.pane_width`, width);
  }

  snapshot(): IdeasSnapshot {
    return {
      notes: this.#ideas(`WHERE removed_at IS NULL`),
      links: this.#all(`SELECT idea_id AS ideaId, discussion_id AS discussionId FROM idea_links ORDER BY rowid`) as IdeaLink[],
      suggestions: this.#suggestions(`WHERE status <> 'saved'`),
      paneWidth: this.paneWidth(),
    };
  }

  paneWidth() {
    const [settings] = this.#all(`SELECT pane_width AS paneWidth FROM idea_settings`) as { paneWidth: number }[];
    return settings?.paneWidth ?? ideaPaneWidths.initial;
  }

  /** What the Ideas page of these projects shows. */
  ofProjects(projectIds: readonly string[]): Omit<IdeasSnapshot, "paneWidth"> {
    const [ids, isOwn] = [JSON.stringify(projectIds), `project_id IN (SELECT value FROM json_each(?))`];
    return {
      notes: this.#ideas(`WHERE removed_at IS NULL AND ${isOwn}`, ids),
      links: this.#all(`SELECT idea_id AS ideaId, discussion_id AS discussionId FROM idea_links WHERE idea_id IN (SELECT id FROM ideas WHERE ${isOwn}) ORDER BY rowid`, ids) as IdeaLink[],
      suggestions: this.#suggestions(`WHERE status <> 'saved' AND ${isOwn}`, ids),
    };
  }

  view(projectIds: readonly string[], discussionIds: readonly string[]): IdeasSnapshot {
    const [pages, around] = [this.ofProjects(projectIds), this.around(discussionIds)];
    const noteIds = new Set(pages.notes.map(({ id }) => id));
    const isLinked = (link: IdeaLink) => pages.links.some(({ ideaId, discussionId }) => ideaId === link.ideaId && discussionId === link.discussionId);
    return {
      notes: [...pages.notes, ...around.notes.filter(({ id }) => !noteIds.has(id))],
      links: [...pages.links, ...around.links.filter((link) => !isLinked(link))],
      suggestions: pages.suggestions,
      paneWidth: this.paneWidth(),
    };
  }

  /** The notes that started these discussions, and those that were saved from them. */
  around(discussionIds: readonly string[]): Pick<IdeasSnapshot, "notes" | "links"> {
    const ids = JSON.stringify(discussionIds);
    return {
      notes: this.#ideas(
        `WHERE removed_at IS NULL AND (id IN (SELECT idea_id FROM idea_links WHERE discussion_id IN (SELECT value FROM json_each(?1)))
           OR EXISTS (SELECT 1 FROM json_each(sources) AS source WHERE source.value ->> '$.discussionId' IN (SELECT value FROM json_each(?1))))`,
        ids,
      ),
      links: this.#all(`SELECT idea_id AS ideaId, discussion_id AS discussionId FROM idea_links WHERE discussion_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`, ids) as IdeaLink[],
    };
  }

  #ideas(where: string, ...values: SQLInputValue[]) {
    const rows = this.#all(`SELECT ${ideaColumns} FROM ideas ${where} ORDER BY rowid`, ...values) as (Omit<Idea, "sources" | "isRemoved"> & { sources: string; isRemoved: number })[];
    return rows.map((row): Idea => ({ ...row, sources: JSON.parse(row.sources) as Idea["sources"], isRemoved: row.isRemoved === 1 }));
  }

  #suggestions(where: string, ...values: SQLInputValue[]) {
    const rows = this.#all(`SELECT ${suggestionColumns} FROM idea_suggestions ${where} ORDER BY rowid`, ...values) as (Omit<IdeaSuggestion, "sources"> & { sources: string })[];
    return rows.map((row): IdeaSuggestion => {
      const sources = JSON.parse(row.sources) as IdeaSuggestion["sources"];
      // Older profiles only stored the passage. Recover its author without loading the transcript.
      for (const source of sources) {
        if (source.raisedBy || !source.entryId) continue;
        const [entry] = this.#all("SELECT role FROM entries WHERE id = ?", source.entryId) as { role: string }[];
        if (entry) {
          source.raisedBy = entry.role === "user" ? "You" : "Octave";
          source.via = "Live";
        }
      }
      return { ...row, sources };
    });
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    return Number(this.#database.prepare(sql).run(...values).changes);
  }

  #all(sql: string, ...values: SQLInputValue[]): unknown[] {
    return this.#database.prepare(sql).all(...values).map((row) => ({ ...row }));
  }
}
