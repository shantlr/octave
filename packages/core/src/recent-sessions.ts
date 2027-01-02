import type { DatabaseSync } from "node:sqlite";
import { recentSessionLimit } from "@octave/contracts";

/** Ranks the interactions so far by the last message of a person. A launch is no message that somebody wrote. */
export const recentSessionsMigration = `
  CREATE TABLE recent_sessions (
    discussion_id TEXT PRIMARY KEY REFERENCES discussions (id),
    -- The highest was the last one.
    interaction INTEGER NOT NULL UNIQUE,
    -- Its row in the sidebar. NULL for a session that is not among the recent ones.
    place INTEGER
  ) STRICT;
  INSERT INTO recent_sessions (discussion_id, interaction)
    SELECT main.id, max(e.position)
    FROM entries e JOIN runs r ON r.id = e.run_id JOIN discussions d ON d.id = e.discussion_id
    JOIN discussions main ON main.id = coalesce(json_extract(d.focus, '$.mainId'), d.id)
    WHERE e.role = 'user' AND r.origin = 'user' AND r.submission_id NOT LIKE 'launch-%'
    GROUP BY main.id;
  UPDATE recent_sessions SET place = ranked.place FROM (
    SELECT discussion_id, row_number() OVER (ORDER BY interaction DESC) - 1 AS place
    FROM recent_sessions JOIN discussions ON id = discussion_id WHERE closed_at IS NULL
    ORDER BY interaction DESC LIMIT ${recentSessionLimit}
  ) AS ranked WHERE ranked.discussion_id = recent_sessions.discussion_id;
`;

/** Every session that stays keeps its row, and a newcomer takes the row of one that left. `members` has the latest first. */
export function arrangeRecent(places: readonly string[], members: readonly string[]) {
  const newcomers = members.filter((id) => !places.includes(id));
  return [...places.flatMap((id) => (members.includes(id) ? [id] : newcomers.splice(0, 1))), ...newcomers];
}

/** The open sessions that the person wrote to last. The connection belongs to the store of the core. */
export class RecentSessionStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  list() {
    return this.#ids("SELECT discussion_id AS id FROM recent_sessions WHERE place IS NOT NULL ORDER BY place");
  }

  /** Returns whether anything changed. Each letter of a draft comes through here. */
  interacted(discussionId: string) {
    const [latest] = this.#ids("SELECT discussion_id AS id FROM recent_sessions ORDER BY interaction DESC LIMIT 1");
    if (latest === discussionId) return false;
    this.#database.prepare(`INSERT INTO recent_sessions (discussion_id, interaction) SELECT ?, coalesce(max(interaction), 0) + 1 FROM recent_sessions WHERE true
      ON CONFLICT (discussion_id) DO UPDATE SET interaction = excluded.interaction`).run(discussionId);
    return true;
  }

  /** Fits the rows to the sessions that are open now. Returns them only when they changed. */
  settle() {
    const places = this.list();
    const members = this.#ids(`SELECT discussion_id AS id FROM recent_sessions JOIN discussions ON discussions.id = discussion_id
      WHERE closed_at IS NULL ORDER BY interaction DESC LIMIT ${recentSessionLimit}`);
    const next = arrangeRecent(places, members);
    if (next.join() === places.join()) return undefined;
    this.#database.exec("UPDATE recent_sessions SET place = NULL WHERE place IS NOT NULL");
    const save = this.#database.prepare("UPDATE recent_sessions SET place = ? WHERE discussion_id = ?");
    next.forEach((id, place) => save.run(place, id));
    return next;
  }

  #ids(sql: string) {
    return (this.#database.prepare(sql).all() as { id: string }[]).map(({ id }) => id);
  }
}
