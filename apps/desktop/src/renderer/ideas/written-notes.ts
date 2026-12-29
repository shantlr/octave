import type { IdeaSource } from "@octave/contracts";
import { useSyncExternalStore } from "react";

/** What this window wrote into a note. Newer than the workspace, because the answer to a save and its event come later. */
export interface WrittenNote {
  projectId: string;
  text: string;
  source: IdeaSource | null;
  /** False while a new note has no words yet. */
  isSent: boolean;
  state: "new" | "saving" | "saved" | "failed";
  saving: Promise<boolean>;
}

/** Kept until the window closes, so all places that show a note agree and unsaved words come back with it. */
const written = new Map<string, WrittenNote>();
const listeners = new Set<() => void>();

const put = (ideaId: string, note: WrittenNote) => {
  written.set(ideaId, note);
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useWrittenNote = (ideaId: string | undefined) => useSyncExternalStore(subscribe, () => (ideaId === undefined ? undefined : written.get(ideaId)));

/** True for words that have no good answer yet. */
export function hasUnsavedWords(ideaId: string) {
  const note = written.get(ideaId);
  return note !== undefined && note.isSent && note.state !== "saved";
}

/** Saves a note with every change. `isKnown` says that the note is in the workspace. */
export function writeNote(ideaId: string, projectId: string, text: string, source: IdeaSource | null, isKnown: boolean): Promise<boolean> {
  const before = written.get(ideaId);
  const isSent = isKnown || before?.isSent === true || text.trim() !== "";
  const saving = isSent
    ? window.octave.ideas.save(ideaId, projectId, text, source).then(
        ({ status }) => status === "accepted",
        () => false,
      )
    : Promise.resolve(true);
  const note: WrittenNote = { projectId, text, source, isSent, state: isSent ? "saving" : "new", saving };
  put(ideaId, note);
  if (isSent) {
    void saving.then((isSaved) => {
      // Newer words have their own answer.
      if (written.get(ideaId) === note) put(ideaId, { ...note, state: isSaved ? "saved" : "failed" });
    });
  }
  return saving;
}

/** Waits for the last words, and tries once more when they failed. True when nothing is left unsaved. */
export async function ensureSaved(ideaId: string): Promise<boolean> {
  const note = written.get(ideaId);
  if (!note) return true;
  const isSaved = await note.saving;
  const latest = written.get(ideaId)!;
  // More was written while waiting.
  if (latest.saving !== note.saving) return ensureSaved(ideaId);
  if (isSaved) return true;
  const retry = writeNote(ideaId, latest.projectId, latest.text, latest.source, true);
  const retried = await retry;
  return written.get(ideaId)?.saving === retry ? retried : ensureSaved(ideaId);
}
