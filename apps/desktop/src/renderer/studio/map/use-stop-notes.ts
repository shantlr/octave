import { isWholeScreen, wholeScreen, type DesignComment, type DesignRevision, type MapSpot } from "@octave/contracts";
import { useRef, useState } from "react";
import { useWorkspaceStore } from "../../workspace.ts";

/** What a note of a review is about. A planned screen has no page, so its note belongs to a mockup near it. */
export interface NotePlace {
  discussionId: string;
  screenId: string;
  revision: DesignRevision;
  spot?: MapSpot;
}

interface StopNotesOptions {
  comments: DesignComment[] | undefined;
  /** The discussion or thread on screen. */
  threadOf: (discussionId: string) => string;
}

const patience = 500;

/** Whether this comment is the note of that screen. */
export const isNoteOf = ({ revision, spot }: Pick<NotePlace, "revision" | "spot">, { revisionId, target }: DesignComment) =>
  spot ? "spot" in target && target.spot === "planned" && target.name === spot.name : revisionId === revision.id && isWholeScreen(target);

/** The notes that someone writes at the stops of a review. They are comments like any other, and save themselves. */
export function useStopNotes({ comments, threadOf }: StopNotesOptions) {
  /** Keep the exact input while pending, then only while it represents the same saved note. */
  type Edit = { words: string; savedId?: string | null };
  const [written, setWritten] = useState<Readonly<Record<string, Edit | undefined>>>({});
  const latest = useRef(written);
  const waiting = useRef(new Map<string, { place: NotePlace; timer: number }>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const keyOf = ({ discussionId, screenId, revision }: NotePlace) => `${threadOf(discussionId)} ${screenId} ${revision.id}`;
  const put = (key: string, edit: Edit | undefined) => {
    latest.current = { ...latest.current, [key]: edit };
    setWritten(latest.current);
  };
  const saved = (place: NotePlace, all = comments) => all?.find((comment) => comment.discussionId === threadOf(place.discussionId) && isNoteOf(place, comment));

  const save = async (place: NotePlace, thread: string) => {
    const key = keyOf(place);
    const edit = latest.current[key];
    if (!edit || edit.savedId !== undefined) return true;
    const { words } = edit;
    const existing = useWorkspaceStore.getState().workspace?.designComments.find((comment) => comment.discussionId === thread && isNoteOf(place, comment));
    const text = words.trim();
    let isSaved = text === (existing?.text ?? "");
    if (!isSaved && text === "") isSaved = (await window.octave.designs.removeComment(thread, existing!.id).catch(() => undefined))?.status === "accepted";
    else if (!isSaved) {
      const { id, studio } = place.revision;
      const result = await window.octave.designs.saveComment({ id: existing?.id ?? `design-comment-${crypto.randomUUID()}`, discussionId: thread, revisionId: id, digest: existing?.digest ?? studio?.digest ?? null, target: existing?.target ?? place.spot ?? wholeScreen, text, ...(existing && { previousTarget: existing.target }) }).catch(() => undefined);
      isSaved = result?.status === "accepted";
    }
    if (isSaved && latest.current[key] === edit) {
      const comment = saved(place, useWorkspaceStore.getState().workspace?.designComments);
      put(key, words === text ? undefined : { words, savedId: comment?.id ?? null });
    }
    return isSaved;
  };
  /** One after the other, so that the first save of a note is over before the second one looks for it. */
  const run = (key: string): Promise<boolean> => {
    const entry = waiting.current.get(key);
    if (!entry) return Promise.resolve(true);
    clearTimeout(entry.timer);
    const result = queue.current.then(() => save(entry.place, key.slice(0, key.indexOf(" "))));
    queue.current = result;
    // One that failed is tried again with the next message.
    return result.then((isSaved) => {
      if (isSaved && waiting.current.get(key) === entry) waiting.current.delete(key);
      return isSaved;
    });
  };

  return {
    saveOne: async (place: NotePlace) => {
      if (!await run(keyOf(place))) return;
      return saved(place, useWorkspaceStore.getState().workspace?.designComments);
    },
    textOf: (place: NotePlace) => {
      const edit = written[keyOf(place)];
      const comment = saved(place);
      const text = comment?.text ?? "";
      if (edit && (edit.savedId === undefined || (edit.savedId === (comment?.id ?? null) && edit.words.trim() === text))) return edit.words;
      return text;
    },
    write: (place: NotePlace, words: string) => {
      const key = keyOf(place);
      clearTimeout(waiting.current.get(key)?.timer);
      put(key, { words });
      waiting.current.set(key, { place, timer: window.setTimeout(() => void run(key), patience) });
    },
    /** Notes that are only in this window: still being written, or not saved because something failed. */
    unsaved: (discussionId: string) => [...waiting.current].filter(([key, { place }]) => key.startsWith(`${threadOf(discussionId)} `) && written[key]?.words.trim() && !saved(place)).length,
    /** Saves everything that is written in a discussion. False when some of it could not be saved. */
    flush: async (discussionId: string) => {
      const own = [...waiting.current.keys()].filter((key) => key.startsWith(`${threadOf(discussionId)} `));
      const results = await Promise.all(own.map(run));
      await queue.current;
      return results.every(Boolean);
    },
  };
}

export type StopNotesControl = ReturnType<typeof useStopNotes>;
