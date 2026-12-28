import type { Entry } from "@octave/contracts";

export interface Transcript {
  ids: readonly string[];
  // The thread groups entries by run. Only user prompts are needed for titles and retries.
  order: readonly (Pick<Entry, "id" | "runId" | "role"> & { prompt: string | undefined })[];
  byId: ReadonlyMap<string, Entry>;
}

export type Transcripts = ReadonlyMap<string, Transcript>;
export const emptyTranscript: Transcript = { ids: [], order: [], byId: new Map() };

/** A page can overlap live entries. Keep the newer text and its position. */
export function addEntries(current: Transcripts, entries: Entry[], prepend = false): Transcripts {
  const next = new Map(current);
  for (const [id, group] of Map.groupBy(entries, entry => entry.discussionId)) {
    const previous = current.get(id) ?? emptyTranscript;
    const byId = new Map(previous.byId);
    const added = [];
    for (const entry of group) {
      if (byId.has(entry.id)) continue;
      byId.set(entry.id, entry);
      added.push(entry.id);
    }
    if (!added.length) continue;
    const ids = prepend ? [...added, ...previous.ids] : [...previous.ids, ...added];
    const order = ids.map(id => {
      const { runId, role, text } = byId.get(id)!;
      return { id, runId, role, prompt: role === "user" ? text : undefined };
    });
    next.set(id, { byId, ids, order });
  }
  return next;
}

export function appendText(current: Transcripts, discussionId: string, entryId: string, text: string): Transcripts {
  const transcript = current.get(discussionId);
  const entry = transcript?.byId.get(entryId);
  if (!transcript || !entry) return current;
  const byId = new Map(transcript.byId).set(entryId, { ...entry, text: entry.text + text });
  return new Map(current).set(discussionId, { ...transcript, byId });
}
