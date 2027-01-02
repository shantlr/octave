import type { DatabaseSync } from "node:sqlite";
import { emptyBrief, readDocument, type Brief, type HistoryMatch } from "@octave/contracts";

/**
 * The sessions of a project, together with the discussions that their work came from and everything that came from those.
 * An implementation can belong to another project than its discussion, and both are one piece of work.
 */
const family = `
  own(id) AS (
    SELECT id FROM discussions WHERE home_project_id = :projectId
    UNION SELECT discussion_id FROM discussion_links WHERE project_id = :projectId
  ),
  origins(id) AS (
    SELECT id FROM own
    UNION SELECT planning_discussion_id FROM implementations WHERE discussion_id IN (SELECT id FROM own) AND planning_discussion_id IS NOT NULL
  ),
  family(id) AS (
    SELECT id FROM origins
    UNION SELECT discussion_id FROM implementations WHERE planning_discussion_id IN (SELECT id FROM origins)
  )`;

/** The first message of each of these discussions. */
export function openings(db: DatabaseSync, discussionIds: readonly string[]) {
  return db.prepare(`
    SELECT e.discussion_id AS discussionId, e.text FROM json_each(?) AS asked JOIN entries e
      ON e.position = (SELECT position FROM entries WHERE discussion_id = asked.value AND role = 'user' ORDER BY position LIMIT 1)
  `).all(JSON.stringify(discussionIds)) as unknown as { discussionId: string; text: string }[];
}

/** The text below the heading of the goal in an approved brief. The goal of a quick fix has no headings. */
export const goalOfScope = (markdown: string) => /^## Goal[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(markdown)?.[1] ?? markdown;

export function goalOfBrief(brief: Brief | undefined) {
  const document = brief?.plan?.outcomes[0]?.document;
  return (document !== undefined && readDocument(emptyBrief, document)?.goal) || brief?.goal;
}

/** The first message of each session that has every word. A word also stands for longer ones that begin with it, because people type while they search. */
export function searchMessages(db: DatabaseSync, projectId: string, query: string): HistoryMatch[] {
  const words = [...new Set(fold(query).match(/[\p{L}\p{M}\p{N}]+/gu))];
  if (!words.length) return [];
  // `snippet` of SQLite would look up the beginnings of words again for each message, which takes seconds when many begin like that.
  const rows = db.prepare(`
    WITH ${family},
    firsts(position) AS MATERIALIZED (
      SELECT min(e.position) FROM session_text JOIN entries e ON e.position = session_text.rowid
      WHERE session_text MATCH :terms AND e.discussion_id IN (SELECT id FROM family) GROUP BY e.discussion_id
    )
    SELECT e.discussion_id AS discussionId, e.id AS entryId, e.text FROM firsts f JOIN entries e ON e.position = f.position
  `).all({ projectId, terms: words.map((word) => `"${word}"*`).join(" AND ") }) as { discussionId: string; entryId: string; text: string }[];
  const pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${words.toSorted((a, b) => b.length - a.length).join("|")})[\\p{L}\\p{M}\\p{N}]*`, "gu");
  return rows.map(({ text, ...row }) => ({ ...row, passage: cutPassage(text, words, pattern) }));
}

/** As the index compares: without accents, and in lowercase. The length stays the same, so a place in the result is one in the text. */
const fold = (text: string) => text.replace(/[^\0-\x7f]/g, (letter) => letter.normalize("NFD")[0]!).replace(/[^\0-\x7f]|[A-Z]+/g, (part) => {
  const small = part.toLowerCase();
  return small.length === part.length ? small : part;
});

const passageLength = 200;
/** How much stands before the first match, so that the words around it say something. */
const lead = 50;

/** Around the place where most of the words are close to each other. The list shows plain text. */
function cutPassage(message: string, words: readonly string[], pattern: RegExp): HistoryMatch["passage"] {
  const text = message.replace(/\*\*|__|`|^#{1,6} /gm, "").replace(/\s+/g, " ").trim();
  const places = [...fold(text).matchAll(pattern)].slice(0, 200).map((match) => ({ start: match.index, end: match.index + match[0].length, word: words.find((word) => match[0].startsWith(word)) }));
  let best = 0;
  let most = 0;
  for (const [index, { start }] of places.entries()) {
    const near = new Set<string | undefined>();
    for (let next = index; next < places.length && places[next]!.end - start <= passageLength - lead; next += 1) near.add(places[next]!.word);
    if (near.size > most) [best, most] = [index, near.size];
  }
  const first = places[best]?.start ?? 0;
  // Begins with a whole word, unless there is no space.
  const space = text.indexOf(" ", first - lead);
  const from = first <= lead ? 0 : space !== -1 && space < first ? space + 1 : first - lead;
  const until = Math.min(text.length, from + passageLength);

  const parts: HistoryMatch["passage"] = [];
  let at = from;
  for (const { start, end } of places) {
    if (start < from || start >= until) continue;
    parts.push({ text: text.slice(at, start), isMatch: false }, { text: text.slice(start, Math.min(end, until)), isMatch: true });
    at = Math.min(end, until);
  }
  parts.push({ text: text.slice(at, until) + (until < text.length ? "…" : ""), isMatch: false });
  if (from > 0) parts.unshift({ text: "…", isMatch: false });
  return parts.filter((part) => part.text !== "");
}
