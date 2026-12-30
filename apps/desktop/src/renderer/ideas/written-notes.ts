import type { IdeaSource } from "@octave/contracts";
import { useSyncExternalStore } from "react";

/** What this window wrote into a note. Newer than the workspace, because the answer to a save and its event come later. */
export interface WrittenNote {
  projectId: string;
  text: string;
  source: IdeaSource | null;
  /** False while a new note has no words yet. */
  isSent: boolean;
  /** True for an idea that was started in the Ideabox, until it is saved and opened again. Without words it is not kept. */
  isNew: boolean;
  /** Its editor was closed with words in it. */
  hasLeft: boolean;
  /** Saves of an idea that started here go one after the other, so a late one cannot bring back what was cleared. */
  isQueued: boolean;
  state: "new" | "saving" | "saved" | "failed";
  saving: Promise<boolean>;
}

/** Kept until the window closes, so all places that show a note agree and unsaved words come back with it. */
const written = new Map<string, WrittenNote>();
/** Ideas that were cleared while they were new. The next words have to bring them back. */
const discarded = new Set<string>();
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

export const writtenNote = (ideaId: string) => written.get(ideaId);

/** True for words that have no good answer yet. */
export function hasUnsavedWords(ideaId: string) {
  const note = written.get(ideaId);
  return note?.state === "saving" || note?.state === "failed";
}

async function save(ideaId: string, projectId: string, text: string, source: IdeaSource | null) {
  const { ideas } = window.octave;
  try {
    if ((await ideas.save(ideaId, projectId, text, source)).status !== "accepted") return false;
    if (!discarded.has(ideaId)) return true;
    if ((await ideas.restore(ideaId)).status !== "accepted") return false;
    discarded.delete(ideaId);
    return true;
  } catch {
    return false;
  }
}

async function discard(ideaId: string) {
  // Also when the answer gets lost, because the core may have removed it.
  discarded.add(ideaId);
  try {
    const result = await window.octave.ideas.remove(ideaId);
    // It is not there when its first save failed.
    return result.status === "accepted" || result.reason === "unknown-idea";
  } catch {
    return false;
  }
}

/** Saves a note with every change. `isKnown` says that the note is in the workspace, `isNew` that the Ideabox just started it. */
export function writeNote(ideaId: string, projectId: string, text: string, source: IdeaSource | null, isKnown: boolean, isNew = false): Promise<boolean> {
  const before = written.get(ideaId);
  const isEmpty = text.trim() === "";
  const isSent = isKnown || before?.isSent === true || !isEmpty;
  const hasLeft = before?.hasLeft ?? false;
  // Without a saved idea there is nothing to open again, for example after its first save failed.
  const origin = { isNew: (before?.isNew ?? isNew) && !(hasLeft && isKnown), hasLeft, isQueued: before?.isQueued ?? isNew };
  const isDiscarded = origin.isNew && isEmpty;
  const send = () => (isDiscarded ? discard(ideaId) : save(ideaId, projectId, text, source));
  // Newer words make a waiting save unnecessary.
  const sendInTurn = async (previous: Promise<boolean>) => {
    await previous;
    return written.get(ideaId)?.saving === saving ? send() : true;
  };
  const saving: Promise<boolean> = !isSent ? Promise.resolve(true) : origin.isQueued && before ? sendInTurn(before.saving) : send();
  put(ideaId, { projectId, text, source, isSent, ...origin, state: isSent ? "saving" : "new", saving });
  if (isSent) {
    void saving.then((isSaved) => {
      const latest = written.get(ideaId)!;
      // Newer words have their own answer.
      if (latest.saving === saving) put(ideaId, { ...latest, state: !isSaved ? "failed" : isDiscarded ? "new" : "saved" });
    });
  }
  return saving;
}

/** The editor of a note closed. A saved idea may be emptied when it is opened again. */
export function leaveNote(ideaId: string) {
  const note = written.get(ideaId);
  if (!note?.isNew) return;
  if (note.text.trim() !== "") put(ideaId, { ...note, hasLeft: true });
  // Clearing it has already discarded it. This tries again when that failed.
  else void ensureSaved(ideaId);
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
  const retry = writeNote(ideaId, latest.projectId, latest.text, latest.source, false);
  const retried = await retry;
  return written.get(ideaId)?.saving === retry ? retried : ensureSaved(ideaId);
}
