import { describeLines, maxMessageLength, type CodeComment, type CodeCommentState } from "@octave/contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isSendShortcut, sendKey } from "../shortcuts.ts";
import { commentStates, sideNames } from "./review-text.ts";

/** Unfinished words are kept this long after the last key. */
const savePause = 400;

interface NotesOptions {
  /** Shows what was saved. */
  reload: () => Promise<void>;
  onAdded: (comment: CodeComment) => void;
  /** For what the person has to know although the note is closed or out of view. */
  onReport: (text: string) => void;
}

/** One comment is written at a time. Its words are never dropped silently: only Cancel and Escape throw them away. */
export function useNotes({ reload, onAdded, onReport }: NotesOptions) {
  const [open, setOpen] = useState<CodeComment>();
  const [problem, setProblem] = useState("");
  const current = useRef<CodeComment>(undefined);
  const words = useRef("");
  const timer = useRef<number>(undefined);
  /** The new note that has not opened its space between the lines yet. */
  const fresh = useRef<string>(undefined);

  const show = (comment: CodeComment | undefined) => {
    clearTimeout(timer.current);
    current.current = comment;
    words.current = comment?.text ?? "";
    setProblem("");
    setOpen(comment);
  };

  const save = async (comment: CodeComment) => {
    const result = await window.octave.review.saveComment(comment).catch(() => undefined);
    if (result?.status === "accepted") return true;
    if (result?.reason === "already-sent") {
      // The message cannot change any more, and trying again would never help. The new words go into a note of their own.
      const copy = await window.octave.review.saveComment({ ...comment, id: `code-comment-${crypto.randomUUID()}`, isAdded: false }).catch(() => undefined);
      if (copy?.status === "accepted") {
        if (current.current?.id === comment.id) show(undefined);
        await reload();
        onReport("This comment was sent already. Your change is a new note, not in the draft yet.");
        return false;
      }
    }
    setProblem(result?.reason === "already-sent" ? "Already sent. Your change was not saved." : result?.reason === "unknown-repository" ? "Not saved. This repository does not belong to the project any more." : "Not saved. Try again.");
    return false;
  };

  /** Closes the note and keeps its words, without adding them to the draft. False when that failed, and the note stays open. */
  const keep = async () => {
    const comment = current.current;
    clearTimeout(timer.current);
    if (!comment) return true;
    const text = words.current.trim();
    if (text !== "" && text !== comment.text && !(await save({ ...comment, text }))) {
      // Closed after all, with the words in another note.
      if (current.current !== comment) return true;
      onReport("Your comment could not be saved, so it stays open. Try again, or cancel it.");
      document.querySelector(".code-comment.editing")?.scrollIntoView({ block: "nearest" });
      return false;
    }
    // Someone deleted the words of a note that was kept while it was being written.
    if (text === "" && !comment.isAdded) await window.octave.review.removeComment(comment.discussionId, comment.id).catch(() => {});
    // First its saved form is there, so nothing disappears in between.
    await reload();
    if (current.current === comment) show(undefined);
    return true;
  };

  const leavePage = useEffectEvent(() => {
    const text = words.current.trim();
    if (current.current && text !== "" && text !== current.current.text) void window.octave.review.saveComment({ ...current.current, text }).catch(() => {});
  });
  useEffect(() => {
    const leave = () => leavePage();
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  return {
    open,
    problem,
    keep,
    start: async (comment: CodeComment) => {
      if (comment.id === current.current?.id) return;
      if (!(await keep())) return;
      fresh.current = comment.text === "" ? comment.id : undefined;
      show(comment);
    },
    /** What is typed so far. Another view draws the note anew, and must not go back to what was saved. */
    wordsOf: (comment: CodeComment) => (current.current?.id === comment.id ? words.current : comment.text),
    takeFresh: (id: string) => {
      const isFresh = fresh.current === id;
      if (isFresh) fresh.current = undefined;
      return isFresh;
    },
    write: (text: string) => {
      words.current = text;
      clearTimeout(timer.current);
      const comment = current.current;
      // A comment that is in the draft changes only when the person says so.
      if (!comment || comment.isAdded || text.trim() === "") return;
      timer.current = window.setTimeout(() => void window.octave.review.saveComment({ ...comment, text }).catch(() => {}), savePause);
    },
    add: async () => {
      const comment = current.current;
      const text = words.current.trim();
      if (!comment || text === "") return;
      clearTimeout(timer.current);
      if (!(await save({ ...comment, text, isAdded: true }))) return;
      await reload();
      if (current.current === comment) show(undefined);
      onAdded(comment);
    },
    cancel: async () => {
      const comment = current.current;
      if (!comment) return;
      clearTimeout(timer.current);
      if (!comment.isAdded) await closeSpace(comment.id);
      if (current.current !== comment) return;
      show(undefined);
      if (comment.isAdded) return;
      await window.octave.review.removeComment(comment.discussionId, comment.id).catch(() => {});
      await reload();
    },
    remove: async (comment: CodeComment) => {
      await closeSpace(comment.id);
      if (current.current?.id === comment.id) show(undefined);
      await window.octave.review.removeComment(comment.discussionId, comment.id).catch(() => {});
      await reload();
    },
  };
}

export type Notes = ReturnType<typeof useNotes>;

const placeOf = (comment: CodeComment) => `${sideNames[comment.side]}, ${describeLines(comment)}`;

interface CommentProps {
  comment: CodeComment;
  notes: Notes;
  state: CodeCommentState | undefined;
  /** Its lines are not on the screen, so it has to show them itself. */
  isDetached: boolean;
}

export function Comment(props: CommentProps) {
  const { comment, notes } = props;
  const isOpen = notes.open?.id === comment.id;
  return (
    <Space id={comment.id} isOpen={isOpen} takeFresh={notes.takeFresh}>
      {isOpen ? <Editor {...props} /> : <Card {...props} />}
    </Space>
  );
}

const motion = { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
const prefersStill = matchMedia("(prefers-reduced-motion: reduce)");

/** The place of a comment between the lines. It grows and shrinks, so the code around it moves instead of jumping. */
function Space({ id, isOpen, takeFresh, children }: { id: string; isOpen: boolean; takeFresh: (id: string) => boolean; children: ReactNode }) {
  const space = useRef<HTMLDivElement>(null);
  const last = useRef<{ isOpen: boolean; height: number }>(undefined);
  // The height before a change is only known while nothing has changed yet.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (last.current && space.current && space.current.getAnimations().length === 0) last.current.height = space.current.offsetHeight;
    });
    observer.observe(space.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = space.current!;
    const height = element.offsetHeight;
    const isNew = takeFresh(id);
    const from = isNew ? 0 : last.current && last.current.isOpen !== isOpen ? last.current.height : height;
    last.current = { isOpen, height };
    if (prefersStill.matches || from === height) {
      if (isOpen) element.scrollIntoView({ block: "nearest" });
      return;
    }
    const animation = element.animate([{ height: `${from}px`, ...(isNew && { opacity: 0 }) }, { height: `${height}px`, ...(isNew && { opacity: 1 }) }], motion);
    if (!isOpen) return;
    // Stays in view while it grows, also at the lower edge.
    const follow = () => {
      if (!element.isConnected) return;
      element.scrollIntoView({ block: "nearest" });
      if (animation.playState === "running") requestAnimationFrame(follow);
    };
    follow();
  }, [id, isOpen]);
  return (
    <div ref={space} className="comment-space" data-space={id}>
      {children}
    </div>
  );
}

/** Before a comment goes away. */
async function closeSpace(id: string) {
  const element = document.querySelector<HTMLElement>(`[data-space="${CSS.escape(id)}"]`);
  if (!element || prefersStill.matches) return;
  await element.animate([{ height: `${element.offsetHeight}px`, opacity: 1 }, { height: "0px", opacity: 0 }], { ...motion, duration: 160, fill: "forwards" }).finished.catch(() => {});
}

function Origin({ comment, state, isDetached }: Omit<CommentProps, "notes">) {
  return (
    <>
      <div className="origin">
        <strong>{placeOf(comment)}</strong>
        {state && state !== "current" && <span className="stale">{commentStates[state]}</span>}
      </div>
      {isDetached && <pre>{comment.excerpt}</pre>}
    </>
  );
}

function Card({ comment, notes, state, isDetached }: CommentProps) {
  return (
    <section className={`code-comment ${comment.isAdded ? "" : "unfinished"}`} aria-label={`Comment on ${placeOf(comment)}`} data-comment={comment.id}>
      <Origin comment={comment} state={state} isDetached={isDetached} />
      <p>{comment.text}</p>
      <footer>
        <small>{comment.isAdded ? "In the draft" : "Not in the draft yet"}</small>
        <button className="quiet" onClick={() => void notes.start(comment)}>
          {comment.isAdded ? "Edit" : "Continue"}
        </button>
        <button className="quiet" onClick={() => void notes.remove(comment)}>
          Remove
        </button>
      </footer>
    </section>
  );
}

function Editor({ comment, notes, state, isDetached }: CommentProps) {
  const [text, setText] = useState(() => notes.wordsOf(comment));
  const field = useRef<HTMLTextAreaElement>(null);
  const canAdd = text.trim() !== "";
  useLayoutEffect(() => {
    const element = field.current!;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  return (
    <form
      className="code-comment editing"
      aria-label={`Comment on ${placeOf(comment)}`}
      data-comment={comment.id}
      onSubmit={(event) => {
        event.preventDefault();
        if (canAdd) void notes.add();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        void notes.cancel();
      }}
    >
      <Origin comment={comment} state={state} isDetached={isDetached} />
      <textarea
        ref={field}
        aria-label="Comment"
        placeholder="Comment on these lines…"
        maxLength={maxMessageLength}
        value={text}
        onChange={({ target }) => {
          setText(target.value);
          notes.write(target.value);
        }}
        onKeyDown={(event) => {
          if (!isSendShortcut(event)) return;
          event.preventDefault();
          if (!event.repeat && canAdd) void notes.add();
        }}
        onCopy={(event) => {
          const { selectionStart, selectionEnd } = event.currentTarget;
          // Nothing is selected in the note, so the marked lines are what the person means.
          if (selectionStart !== selectionEnd) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", comment.excerpt);
        }}
      />
      <footer>
        <small role="alert">{notes.problem}</small>
        <button type="button" className="quiet" onClick={() => void notes.cancel()}>
          Cancel <kbd>Esc</kbd>
        </button>
        <button className="primary" disabled={!canAdd}>
          {comment.isAdded ? "Update comment" : "Add to draft"} <kbd>{sendKey}</kbd>
        </button>
      </footer>
    </form>
  );
}
