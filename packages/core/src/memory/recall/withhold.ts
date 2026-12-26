import type { Entry } from "@octave/contracts";
import { termsOf } from "./terms.ts";

/** Something that must not come back through old messages. */
export interface Revoked {
  id: string;
  /** Missing when memory no longer says what it was. */
  text: string | undefined;
  /** The message that it came from, as far as this discussion may know. */
  entryId: string | null;
  /** The runs that brought it along. */
  runIds: ReadonlySet<string>;
  /** It still holds in other words. Only replies can rest on the old ones. */
  isCorrected?: boolean;
}

/**
 * The messages that a new session can still get. An agent that had read something can repeat it in any later reply and in any
 * words, so all of those go. The person's own messages stay, unless one is the source or says the same. What the person wrote after
 * the last message that brought it along is newer than its end, so that stays as well.
 *
 * shortcut: replies of a session that was started over without it are left out as well, because nothing records when it was
 * taken back. Keep them once memory has that moment.
 */
export function withhold(entries: readonly Entry[], revoked: readonly Revoked[]) {
  let kept = [...entries];
  for (const { text, entryId, runIds, isCorrected = false } of revoked) {
    const start = entries.findIndex(({ id, runId }) => id === entryId || runIds.has(runId));
    const later = new Set(start === -1 ? [] : entries.slice(start).map(({ id }) => id));
    const last = entries.findLastIndex(({ runId }) => runIds.has(runId));
    const newer = new Set(last === -1 ? [] : entries.slice(last + 1).map(({ id }) => id));
    kept = kept.filter((entry) => {
      if (isCorrected) return entry.role === "user" || !later.has(entry.id);
      if (entry.id === entryId) return false;
      if (later.has(entry.id) && (entry.role === "agent" || text === undefined)) return false;
      return text === undefined || newer.has(entry.id) || !saysTheSame(entry.text, text);
    });
  }
  return kept;
}

/** Two thirds of the words that matter, so the opposite about the same thing is not taken for it. */
function saysTheSame(message: string, statement: string) {
  const wanted = termsOf(statement);
  if (wanted.size === 0) return false;
  const words = termsOf(message);
  const shared = [...wanted].filter((term) => words.has(term)).length;
  return shared >= Math.min(wanted.size, Math.max(2, Math.ceil((wanted.size * 2) / 3)));
}
