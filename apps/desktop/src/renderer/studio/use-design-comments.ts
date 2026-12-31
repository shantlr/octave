import { groupMarks, isWholeScreen, isSameTarget, marksOf, maxMarks, type CommentMark, type DesignComment, type DesignRevision, type Drawing, type NewDesignComment } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";

/** The one note that is being written in a Studio. */
export interface DesignNote {
  comment: NewDesignComment;
  marks: CommentMark[];
  history: CommentMark[][];
  /** The thread that was active when the note was started, or the one that the person chose for it. */
  threadId: string;
  isNew: boolean;
  words: string;
  problem: string;
  isSaving: boolean;
}

interface DesignCommentsOptions {
  comments: DesignComment[] | undefined;
  /** The discussion whose Studio a thread shares. */
  mainOf: (threadId: string) => string;
  /** The thread on screen. */
  activeThread: (discussionId: string) => string;
  /** The chosen thread, or Main once that one has finished. */
  receiver: (discussionId: string, threadId: string) => string;
  show: (revisionId: string, discussionId: string) => void;
  send: (threadId: string, id: string) => Promise<boolean>;
}

/**
 * Comments on mockups while they are written. They outlive the pane and a change of discussion, so no words get lost on the way.
 * `discussionId` is the discussion that the Studio belongs to. A comment itself names the thread that gets it.
 */
export function useDesignComments({ comments, mainOf, activeThread, receiver, show, send }: DesignCommentsOptions) {
  const [notes, setNotes] = useState<Readonly<Record<string, DesignNote | undefined>>>({});
  const [active, setActive] = useState<ReadonlySet<string>>(new Set());
  /** Changes with each request to scroll to a comment, so the same one can be asked for again. */
  const [wanted, setWanted] = useState<{ id: string }>();
  // Several events can ask for the same save before anything is drawn again.
  const latest = useRef(notes);
  const known = useRef(comments);
  // Resolve only marks still attached at save time. Late replies cannot reopen a cancelled draft.
  const context = useRef(new WeakMap<Drawing, Promise<Drawing>>());
  const saving = useRef(new Map<string, Promise<boolean>>());

  const put = (discussionId: string, note: DesignNote | undefined) => {
    latest.current = { ...latest.current, [discussionId]: note };
    setNotes(latest.current);
  };

  useEffect(() => {
    known.current = comments;
    const has = (id: string) => comments?.some((comment) => comment.id === id);
    // It went out with the message, or was removed. Changed words stay, because the person has to decide about them.
    for (const [discussionId, note] of Object.entries(latest.current)) if (note && !note.isNew && !note.isSaving && note.history.length === 0 && note.words === note.comment.text && note.threadId === note.comment.discussionId && !has(note.comment.id)) put(discussionId, undefined);
  }, [comments]);

  const save = async (discussionId: string, note: DesignNote, submit: boolean) => {
    put(discussionId, { ...note, isSaving: true, problem: "" });
    const target = groupMarks(await Promise.all(note.marks.map(mark => "points" in mark ? context.current.get(mark) ?? mark : mark)));
    if (!target) return false;
    const comment = { ...note.comment, target, discussionId: receiver(discussionId, note.threadId), text: note.words.trim() };
    const result = await window.octave.designs.saveComment(note.isNew ? comment : { ...comment, previousTarget: note.comment.target }).catch(() => undefined);
    if (result?.status === "accepted") {
      if (submit && !(await send(comment.discussionId, comment.id).catch(() => false))) {
        put(discussionId, { ...note, comment, isNew: false, isSaving: false, problem: "Not sent. Try again." });
        return false;
      }
      put(discussionId, undefined);
      return true;
    }
    const reason = result?.status === "rejected" ? result.reason : undefined;
    put(discussionId, { ...note, isSaving: false, problem: reason === "already-sent" ? "Already sent. Your change was not saved." : reason === "discussion-closed" ? "This thread has finished. Try again." : reason === "unknown-revision" ? "This mockup is gone, so the comment was not saved." : "Not saved. Try again." });
    return false;
  };

  /** Saves what is written, and closes the note. False when it has to stay open. */
  const keep = (discussionId: string, submit = false): Promise<boolean> => {
    const current = saving.current.get(discussionId);
    if (current) return current;
    const note = latest.current[discussionId];
    if (!note) return Promise.resolve(true);
    const text = note.words.trim();
    if (!note.marks.length && text) {
      put(discussionId, { ...note, problem: "Select an element or draw before saving." });
      return Promise.resolve(false);
    }
    if (text === "" || (!submit && !note.history.length && text === note.comment.text && receiver(discussionId, note.threadId) === note.comment.discussionId)) {
      put(discussionId, undefined);
      return Promise.resolve(true);
    }
    // Leaving the note again must not repeat a save that failed. That takes a click or other words.
    if (note.problem && !submit) return Promise.resolve(false);
    const result = save(discussionId, note, submit).finally(() => saving.current.delete(discussionId));
    saving.current.set(discussionId, result);
    return result;
  };

  const open = async (discussionId: string, { id, discussionId: threadId, revisionId, digest, target, text }: NewDesignComment, isNew: boolean) => {
    // Without the names that the core gave a saved one. Only the core decides about those.
    const comment = { id, discussionId: threadId, revisionId, digest, target, text };
    if (latest.current[discussionId]?.comment.id === comment.id) return;
    if (!latest.current[discussionId] || await keep(discussionId)) put(discussionId, { comment, marks: marksOf(target), history: isNew ? [[]] : [], threadId, isNew, words: comment.text, problem: "", isSaving: false });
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

  function change(discussionId: string, note: DesignNote, marks: CommentMark[]) {
    if (note.isSaving) return;
    if (marks.length > maxMarks) return put(discussionId, { ...note, problem: `A comment can have up to ${maxMarks} targets.` });
    put(discussionId, { ...note, marks, history: [...note.history.slice(-99), note.marks], problem: "" });
  }

  return {
    undo: (discussionId: string) => {
      const note = latest.current[discussionId];
      const marks = note?.history.at(-1);
      if (note && !note.isSaving && marks) put(discussionId, { ...note, marks, history: note.history.slice(0, -1), problem: "" });
    },
    detach: (discussionId: string, index: number) => {
      const note = latest.current[discussionId];
      if (note) change(discussionId, note, note.marks.filter((_, i) => i !== index));
    },
    isOn: (discussionId: string) => active.has(discussionId),
    setOn,
    note: (discussionId: string) => notes[discussionId],
    write: (discussionId: string, words: string) => {
      const note = latest.current[discussionId];
      if (note && !note.isSaving) put(discussionId, { ...note, words, problem: "" });
    },
    /** Only for this note. The conversation on screen stays. */
    choose: (discussionId: string, threadId: string) => {
      const note = latest.current[discussionId];
      if (note && !note.isSaving) put(discussionId, { ...note, threadId, problem: "" });
    },
    keep,
    /** Throws the words away. */
    cancel: (discussionId: string) => put(discussionId, undefined),
    /** On a part that has a comment already, that one opens. */
    comment: ({ id: revisionId, discussionId, studio }: DesignRevision, mark: CommentMark, inspected?: Promise<Drawing>) => {
      if ("points" in mark && inspected) context.current.set(mark, inspected);
      const note = latest.current[discussionId];
      // A place on the map, or a whole screen, is all that one comment is about.
      const isAlone = (item: CommentMark) => "spot" in item || ("selector" in item && isWholeScreen(item));
      if (note?.comment.revisionId === revisionId && !isAlone(mark) && !note.marks.some(isAlone)) {
        const sameKind = note.marks.filter(item => ("points" in mark) === ("points" in item));
        const found = sameKind.findIndex(item => "selector" in mark && "selector" in item && isSameTarget(mark, item));
        return change(discussionId, note, found < 0 ? [...sameKind, mark] : sameKind.filter((_, i) => i !== found));
      }
      const target = groupMarks([mark])!;
      const existing = known.current?.find((comment) => ("spot" in target ? "spot" in comment.target && target.spot === "planned" && comment.target.name === target.name : comment.revisionId === revisionId && "selector" in comment.target && "selector" in target && isWholeScreen(comment.target) === isWholeScreen(target) && isSameTarget(comment.target, target)));
      return existing ? open(discussionId, existing, false) : open(discussionId, { id: `design-comment-${crypto.randomUUID()}`, discussionId: activeThread(discussionId), revisionId, digest: studio?.digest ?? null, target, text: "" }, true);
    },
    open: (comment: DesignComment) => open(mainOf(comment.discussionId), comment, false),
    /** Goes to the part, wherever the person is now. */
    reveal: async (comment: DesignComment) => {
      const discussionId = mainOf(comment.discussionId);
      show(comment.revisionId, discussionId);
      setOn(discussionId, true);
      await open(discussionId, comment, false);
      setWanted({ id: comment.id });
    },
    wanted,
    remove: async ({ id, discussionId: threadId }: Pick<DesignComment, "id" | "discussionId">) => {
      const discussionId = mainOf(threadId);
      // The chip and the pin stay when this fails, so they always show what will be sent.
      const result = await window.octave.designs.removeComment(known.current?.find((comment) => comment.id === id)?.discussionId ?? threadId, id).catch(() => undefined);
      const note = latest.current[discussionId];
      if (note?.comment.id !== id) return;
      put(discussionId, result?.status === "accepted" ? undefined : { ...note, problem: "Not deleted. Try again." });
    },
  };
}

export type DesignCommentsControl = ReturnType<typeof useDesignComments>;
