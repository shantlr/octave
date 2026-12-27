import { isSameTarget, type DesignComment, type DesignRevision, type DesignTarget, type NewDesignComment } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";

/** The one note that is being written in a discussion. */
export interface DesignNote {
  comment: NewDesignComment;
  isNew: boolean;
  words: string;
  problem: string;
  isSaving: boolean;
}

const isIn = (comments: DesignComment[] | undefined, { id, text }: Pick<DesignComment, "id" | "text">) => comments?.some((comment) => comment.id === id && comment.text === text) === true;

/** Comments on mockups while they are written. They outlive the pane and a change of discussion, so no words get lost on the way. */
export function useDesignComments(comments: DesignComment[] | undefined, show: (revisionId: string, discussionId: string) => void) {
  const [notes, setNotes] = useState<Readonly<Record<string, DesignNote | undefined>>>({});
  const [active, setActive] = useState<ReadonlySet<string>>(new Set());
  /** Saved, but not in the workspace yet. The message would go out without it. */
  const [arriving, setArriving] = useState<readonly Pick<DesignComment, "id" | "discussionId" | "text">[]>([]);
  /** Changes with each request to scroll to a comment, so the same one can be asked for again. */
  const [wanted, setWanted] = useState<{ id: string }>();
  // Several events can ask for the same save before anything is drawn again.
  const latest = useRef(notes);
  const known = useRef(comments);
  const saving = useRef(new Map<string, Promise<boolean>>());

  const put = (discussionId: string, note: DesignNote | undefined) => {
    latest.current = { ...latest.current, [discussionId]: note };
    setNotes(latest.current);
  };

  useEffect(() => {
    known.current = comments;
    const has = (id: string) => comments?.some((comment) => comment.id === id);
    setArriving((current) => (current.length > 0 ? current.filter((saved) => !isIn(comments, saved)) : current));
    // It went out with the message, or was removed. Changed words stay, because the person has to decide about them.
    for (const [discussionId, note] of Object.entries(latest.current)) if (note && !note.isNew && !note.isSaving && note.words === note.comment.text && !has(note.comment.id)) put(discussionId, undefined);
  }, [comments]);

  const save = async (discussionId: string, note: DesignNote) => {
    const text = note.words.trim();
    put(discussionId, { ...note, isSaving: true, problem: "" });
    const result = await window.octave.designs.saveComment({ ...note.comment, text }).catch(() => undefined);
    saving.current.delete(discussionId);
    if (result?.status === "accepted") {
      const { id } = note.comment;
      if (!isIn(known.current, { id, text })) setArriving((current) => [...current, { id, discussionId, text }]);
      put(discussionId, undefined);
      return true;
    }
    const reason = result?.status === "rejected" ? result.reason : undefined;
    put(discussionId, { ...note, isSaving: false, problem: reason === "already-sent" ? "Already sent. Your change was not saved." : reason === "unknown-revision" ? "This mockup is gone, so the comment was not saved." : "Not saved. Try again." });
    return false;
  };

  /** Saves what is written, and closes the note. False when it has to stay open. */
  const keep = (discussionId: string, retry = false): Promise<boolean> => {
    const current = saving.current.get(discussionId);
    if (current) return current;
    const note = latest.current[discussionId];
    if (!note) return Promise.resolve(true);
    const text = note.words.trim();
    if (text === "" || text === note.comment.text) {
      put(discussionId, undefined);
      return Promise.resolve(true);
    }
    // Leaving the note again must not repeat a save that failed. That takes a click or other words.
    if (note.problem && !retry) return Promise.resolve(false);
    const result = save(discussionId, note);
    saving.current.set(discussionId, result);
    return result;
  };

  const open = async ({ id, discussionId, revisionId, digest, target, text }: NewDesignComment, isNew: boolean) => {
    // Without the names that the core gave a saved one. Only the core decides about those.
    const comment = { id, discussionId, revisionId, digest, target, text };
    if (latest.current[discussionId]?.comment.id === comment.id) return;
    if (await keep(discussionId)) put(discussionId, { comment, isNew, words: comment.text, problem: "", isSaving: false });
  };

  const setOn = (discussionId: string, isOn: boolean) => {
    if (!isOn) void keep(discussionId);
    setActive((current) => {
      const next = new Set(current);
      if (isOn) next.add(discussionId);
      else next.delete(discussionId);
      return next;
    });
  };

  return {
    isOn: (discussionId: string) => active.has(discussionId),
    setOn,
    note: (discussionId: string) => notes[discussionId],
    write: (discussionId: string, words: string) => {
      const note = latest.current[discussionId];
      if (note && !note.isSaving) put(discussionId, { ...note, words, problem: "" });
    },
    keep,
    /** Throws the words away. */
    cancel: (discussionId: string) => put(discussionId, undefined),
    /** On a part that has a comment already, that one opens. */
    comment: ({ id: revisionId, discussionId, studio }: DesignRevision, target: DesignTarget) => {
      const existing = known.current?.find((comment) => comment.revisionId === revisionId && isSameTarget(comment.target, target));
      return existing ? open(existing, false) : open({ id: `design-comment-${crypto.randomUUID()}`, discussionId, revisionId, digest: studio?.digest ?? null, target, text: "" }, true);
    },
    open: (comment: DesignComment) => open(comment, false),
    /** Goes to the part, wherever the person is now. */
    reveal: async (comment: DesignComment) => {
      show(comment.revisionId, comment.discussionId);
      setOn(comment.discussionId, true);
      await open(comment, false);
      setWanted({ id: comment.id });
    },
    wanted,
    remove: async ({ id, discussionId }: Pick<DesignComment, "id" | "discussionId">) => {
      // The chip and the pin stay when this fails, so they always show what will be sent.
      const result = await window.octave.designs.removeComment(discussionId, id).catch(() => undefined);
      const note = latest.current[discussionId];
      if (note?.comment.id !== id) return;
      put(discussionId, result?.status === "accepted" ? undefined : { ...note, problem: "Not deleted. Try again." });
    },
    /** Why a message cannot go out now. */
    unsaved: (discussionId: string) => {
      const note = notes[discussionId];
      if (note?.isSaving || arriving.some((saved) => saved.discussionId === discussionId)) return "Saving comment…";
      if (note?.problem) return "A comment on the mockup was not saved. Save or cancel it before sending.";
      return note && note.words.trim() !== note.comment.text ? "Save or cancel the comment on the mockup before sending." : undefined;
    },
  };
}

export type DesignCommentsControl = ReturnType<typeof useDesignComments>;
