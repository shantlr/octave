import type { PassageComment } from "@octave/contracts";
import { useLayoutEffect, useRef, useState } from "react";

export type Note =
  | { type: "write"; comment: PassageComment; isNew: boolean; /** Picked from the card with several comments, and takes its place. */ isChosen?: boolean }
  /** Several comments on the place that was clicked. */
  | { type: "choose"; comments: PassageComment[] };

export type CommentSurface = "replies" | "brief" | "findings";

export type PassageDraft =
  | { comments: PassageComment[]; reason?: never }
  | { reason: string; comments?: never };

interface CommentSave {
  note: Extract<Note, { type: "write" }>;
  words: string;
  problem: Promise<string>;
}

// A switch replaces the editor. Keep the original passage and edited words in this window
// until the core accepts them or the person dismisses the failed edit.
// Each surface has an editor of its own, so the key names both.
const saves = new Map<string, CommentSave>();

function save(key: string, note: CommentSave["note"], words: string) {
  const problem = window.octave.saveComment({ ...note.comment, text: words.trim() }).then(
    (result) => {
      if (result.status === "accepted") return "";
      return result.reason === "already-sent" ? "Already sent. Your change was not saved." : "Not saved. Try again.";
    },
    () => "Not saved. Try again.",
  );
  const entry = { note, words, problem };
  saves.set(key, entry);
  return entry;
}

export function useCommentDraft(discussionId: string, comments: PassageComment[], surface: CommentSurface) {
  const key = `${surface}:${discussionId}`;
  const [note, setNote] = useState<Note>();
  const [problem, setProblem] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const [accepted, setAccepted] = useState<CommentSave>();
  const current = useRef<Note>(undefined);
  const text = useRef("");
  const saving = useRef<Promise<boolean>>(undefined);

  const edit = (value: string) => {
    text.current = value;
    const open = current.current;
    setChanged(open?.type === "write" && value.trim() !== open.comment.text);
  };

  const show = (next: Note | undefined) => {
    if (!next && current.current && saves.get(key)?.note === current.current) saves.delete(key);
    current.current = next;
    edit(next?.type === "write" ? next.comment.text : "");
    setProblem("");
    setNote(next);
  };

  const follow = (entry: CommentSave) => {
    setIsSaving(true);
    saving.current = entry.problem.then((message) => {
      saving.current = undefined;
      setIsSaving(false);
      if (message) setProblem(message);
      else {
        setAccepted(entry);
        show(undefined);
      }
      return !message;
    });
    return saving.current;
  };

  useLayoutEffect(() => {
    const entry = saves.get(key);
    if (!entry) return;
    show(entry.note);
    edit(entry.words);
    void follow(entry);
  }, [key]);

  // The IPC answer and the workspace change can arrive in either order. The composer
  // needs the saved words in the same snapshot it uses to build the message.
  useLayoutEffect(() => {
    if (accepted && comments.some(({ id, text }) => id === accepted.note.comment.id && text === accepted.words.trim())) setAccepted(undefined);
  }, [accepted, comments]);

  const keep = (retry = false): Promise<boolean> => {
    if (saving.current) return saving.current;
    const open = current.current;
    // Focus, mouse and unmount can all ask for the same save. A failed edit waits for
    // an explicit retry or new words, even if another discussion opens.
    if (!retry && saves.get(key)?.words === text.current) return Promise.resolve(false);
    const words = text.current.trim();
    if (open?.type === "write" && words && words !== open.comment.text) return follow(save(key, open, text.current));
    show(undefined);
    return Promise.resolve(true);
  };

  const submission: PassageDraft = isSaving || accepted
    ? { reason: "Saving comment…" }
    : changed
      ? { reason: "Save or cancel the comment before sending." }
      : { comments };
  return { note, current, text, edit, show, keep, problem, setProblem, isSaving, submission };
}
