import { maxMessageLength, type PassageComment } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { useCommentDraft, type Note } from "./use-comment-draft.ts";
import { Icon } from "./controls.tsx";
import { bringIntoView, placeCard, type ThreadAccess } from "./passage-layout.ts";
import { topicOf } from "./conversation/question-topic.ts";
import { findPassage, paint, paintedAt, readText, selectedPassage } from "./passages.ts";
import { isSendShortcut, sendKey } from "./shortcuts.ts";

/** Which comment a highlight on the page belongs to. */
const painted = new Map<AbstractRange, PassageComment>();

/** Marks the passages of one reply. A passage that is not exactly where it was stays unmarked. */
export function usePassageHighlights(reply: RefObject<HTMLElement | null>, comments: PassageComment[] | undefined, text: string) {
  useLayoutEffect(() => {
    if (!comments) return;
    const rendered = readText(reply.current!);
    const found = comments.flatMap((comment) => {
      const range = findPassage(rendered, comment);
      return range ? [{ comment, range }] : [];
    });
    const overlaps = found.flatMap(({ comment, range }, index) =>
      found.slice(index + 1).flatMap((other) => {
        const isInside = other.comment.start < comment.end && comment.start < other.comment.end;
        if (!isInside) return [];
        const shared = range.cloneRange();
        if (other.comment.start > comment.start) shared.setStart(other.range.startContainer, other.range.startOffset);
        if (other.comment.end < comment.end) shared.setEnd(other.range.endContainer, other.range.endOffset);
        return [shared];
      }),
    );
    for (const { range, comment } of found) painted.set(range, comment);
    const clear = [paint("comment", found.map(({ range }) => range)), paint("comment-overlap", overlaps)];
    return () => {
      for (const work of clear) work();
      for (const { range } of found) painted.delete(range);
    };
  }, [reply, comments, text]);
}

const commentsAt = (x: number, y: number) => [...new Set(paintedAt(x, y).flatMap((range) => (range && painted.get(range)) ?? []))];

interface CommentingOptions {
  /** What the passages are from. Each has an open note of its own. */
  surface?: "replies" | "brief";
  discussionId: string;
  comments: PassageComment[];
  thread: ThreadAccess;
  message: RefObject<HTMLTextAreaElement | null>;
  coreStopped: boolean;
  /** Keeps a passage outside of the draft, with the words of the note if there are any. */
  onSaveIdea?: (passage: PassageComment, words: string) => Promise<boolean>;
}

/** People select a word with two clicks and a paragraph with three. A note after the second one would be in the way of the third. */
const thirdClickDelay = 250;

const replyOf = (thread: Element, { entryId }: PassageComment) => thread.querySelector(entryId === null ? "[data-brief]" : `[data-entry="${CSS.escape(entryId)}"]`);

function rangeOf(thread: Element, comment: PassageComment) {
  const reply = replyOf(thread, comment);
  return reply ? findPassage(readText(reply), comment) : undefined;
}

/** One note at a time. Its words are never dropped silently: only Escape and Cancel throw them away. */
export function useCommenting({ surface = "replies", discussionId, comments, thread, message, coreStopped, onSaveIdea }: CommentingOptions) {
  const { note, current, text, edit, show, keep, problem, setProblem, isSaving, submission } = useCommentDraft(discussionId, comments, surface);
  const [wanted, setWanted] = useState<PassageComment>();
  /** Whether the current press of the mouse changed the selection. An older one stays selected until after the click. */
  const hasSelected = useRef(false);

  const saveIdea = async () => {
    const open = current.current;
    if (open?.type !== "write" || !onSaveIdea) return;
    const isSaved = await onSaveIdea(open.comment, text.current.trim());
    if (current.current !== open) return;
    if (!isSaved) return setProblem("Not saved. Try again.");
    show(undefined);
    message.current?.focus();
  };

  const open = async (next: Note) => {
    if (coreStopped || !(await keep()) || !thread.ref.current) return;
    show(next);
  };

  const openSelection = (passage: NonNullable<ReturnType<typeof selectedPassage>>) => {
    const existing = comments.find(({ entryId, start, end, quote }) => entryId === passage.entryId && start === passage.start && end === passage.end && quote === passage.quote);
    void open(existing ? { type: "write", comment: existing, isNew: false } : { type: "write", comment: { id: `comment-${crypto.randomUUID()}`, discussionId, text: "", ...passage }, isNew: true });
  };

  // The listeners stay, and always use what is on screen now.
  const latest = useRef({ keep, openSelection });
  useLayoutEffect(() => {
    latest.current = { keep, openSelection };
  });

  useEffect(() => {
    let timer: number | undefined;
    const isOutside = (target: EventTarget | null) => target instanceof Element && !target.closest(".note");
    const press = ({ target, offsetX }: globalThis.MouseEvent) => {
      hasSelected.current = false;
      clearTimeout(timer);
      if (!current.current || !isOutside(target)) return;
      // The thread's margins dismiss the note, but dragging its scrollbar should not.
      const pane = thread.ref.current;
      if (pane && target === pane && offsetX >= pane.clientWidth) return;
      void latest.current.keep();
    };
    const release = ({ button, detail }: globalThis.MouseEvent) => {
      if (button !== 0) return;
      clearTimeout(timer);
      // Capture the visible words before streaming resumes and before the double-click delay.
      const passage = selectedPassage(thread.ref.current!);
      if (!passage) return;
      // A click still belongs to this release and comes first. It can have opened the address of a link.
      timer = window.setTimeout(() => hasSelected.current && !document.querySelector(":popover-open") && latest.current.openSelection(passage), detail === 2 ? thirdClickDelay : 0);
    };
    const select = () => (hasSelected.current = true);
    const focus = ({ target }: FocusEvent) => {
      if (current.current && isOutside(target as Element) && target !== thread.ref.current) void latest.current.keep();
    };
    const leavePage = () => {
      if (current.current) void latest.current.keep();
    };
    document.addEventListener("mousedown", press, true);
    document.addEventListener("mouseup", release, true);
    document.addEventListener("selectionchange", select);
    document.addEventListener("focusin", focus);
    window.addEventListener("pagehide", leavePage);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", press, true);
      document.removeEventListener("mouseup", release, true);
      document.removeEventListener("selectionchange", select);
      document.removeEventListener("focusin", focus);
      window.removeEventListener("pagehide", leavePage);
      // Another discussion was opened.
      leavePage();
    };
  }, []);

  const isOpen = note !== undefined;
  useLayoutEffect(() => thread.hold(isOpen), [isOpen]);

  /** Goes to the passage, through older messages if necessary, and opens the comment there. */
  useEffect(() => {
    if (!wanted) return;
    const finish = () => {
      setWanted(undefined);
      const range = rangeOf(thread.ref.current!, wanted);
      if (range) bringIntoView(thread, range);
      void open({ type: "write", comment: wanted, isNew: false });
    };
    if (replyOf(thread.ref.current!, wanted) || thread.older === null) return finish();
    let isCurrent = true;
    void thread.loadOlder().then((isLoaded) => {
      if (!isLoaded && isCurrent) finish();
    });
    return () => {
      isCurrent = false;
    };
  }, [wanted, thread.older]);

  return {
    submission,
    /** Belongs into the text column, so it moves along with its passage. */
    note: note && (
      <NoteCard
        key={note.type === "write" ? note.comment.id : "choose"}
        note={note}
        thread={thread.ref}
        problem={problem}
        initialText={text.current}
        isSaving={isSaving}
        onText={edit}
        onChoose={(comment) => void open({ type: "write", comment, isNew: false, isChosen: true })}
        onSave={() => void keep(true).then((isDone) => isDone && message.current?.focus())}
        onSaveIdea={onSaveIdea && (() => void saveIdea())}
        onCancel={() => {
          const range = note.type === "write" && note.isNew ? rangeOf(thread.ref.current!, note.comment) : undefined;
          show(undefined);
          thread.ref.current!.focus({ preventScroll: true });
          // The way it was before the note opened, so the text can still be copied.
          if (range) getSelection()!.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
        }}
      />
    ),
    reveal: setWanted,
    onClick: ({ clientX, clientY, target }: MouseEvent) => {
      if ((hasSelected.current && !getSelection()!.isCollapsed) || (target as Element).closest("a, button, .note")) return;
      const [comment, ...others] = commentsAt(clientX, clientY);
      if (comment) void open(others.length > 0 ? { type: "choose", comments: [comment, ...others].sort((one, other) => one.start - other.start) } : { type: "write", comment, isNew: false });
    },
    onMouseMove: ({ clientX, clientY, buttons, currentTarget }: MouseEvent<HTMLElement>) => {
      if (painted.size > 0 || currentTarget.style.cursor) currentTarget.style.cursor = buttons === 0 && commentsAt(clientX, clientY).length > 0 ? "pointer" : "";
    },
  };
}

const prefersStill = matchMedia("(prefers-reduced-motion: reduce)");

/** The note is over at once. Only a picture of it fades, which takes no clicks, keys or focus. Call it while the card is still on the page. */
function fadeOut(card: HTMLElement) {
  const column = card.parentElement!;
  // It can be dismissed while it still appears, and goes on from there.
  const { opacity, transform } = getComputedStyle(card);
  queueMicrotask(() => {
    // Effects also end without the card going away, and the whole discussion can go with it.
    if (prefersStill.matches || card.isConnected || !column.isConnected) return;
    const picture = card.cloneNode(true) as HTMLElement;
    for (const name of ["role", "aria-label"]) picture.removeAttribute(name);
    picture.ariaHidden = "true";
    picture.inert = true;
    picture.style.animation = "none";
    column.append(picture);
    picture.animate([{ opacity, transform }, { opacity: 0, transform }], { duration: 100, easing: "ease-out" }).onfinish = () => picture.remove();
  });
}

interface NoteCardProps {
  note: Note;
  thread: RefObject<HTMLElement | null>;
  problem: string;
  initialText: string;
  isSaving: boolean;
  onText: (text: string) => void;
  onChoose: (comment: PassageComment) => void;
  onSave: () => void;
  onSaveIdea: (() => void) | undefined;
  onCancel: () => void;
}

function NoteCard({ note, thread, problem, initialText, isSaving, onText, onChoose, onSave, onSaveIdea, onCancel }: NoteCardProps) {
  const comment = note.type === "write" ? note.comment : note.comments[0]!;
  const card = useRef<HTMLFormElement>(null);
  const [text, setText] = useState(initialText);
  const [isLost, setIsLost] = useState(false);
  /** The chosen comment opens in the same place, so nothing fades. */
  const hasChosen = useRef(false);

  useLayoutEffect(() => {
    let range: Range | undefined;
    let clear: (() => void) | undefined;
    const place = () => placeCard(card.current!, thread.current!, range);
    // Streaming Markdown can replace the selected nodes even when the words stay put.
    const refresh = () => {
      clear?.();
      range = rangeOf(thread.current!, comment);
      setIsLost(range === undefined);
      clear = range && paint("comment-open", [range]);
      place();
    };
    refresh();
    const reply = replyOf(thread.current!, comment);
    const changes = new MutationObserver(refresh);
    if (reply) changes.observe(reply, { subtree: true, childList: true, characterData: true });
    const field = card.current!.querySelector<HTMLElement>("textarea, button")!;
    field.focus({ preventScroll: true });
    if (field instanceof HTMLTextAreaElement) field.setSelectionRange(field.value.length, field.value.length);
    const observer = new ResizeObserver(place);
    const element = card.current!;
    for (const observed of [thread.current!, element, element.offsetParent!]) observer.observe(observed);
    return () => {
      if (!hasChosen.current) fadeOut(element);
      observer.disconnect();
      changes.disconnect();
      clear?.();
    };
  }, []);

  return (
    <form
      ref={card}
      className="note"
      data-chosen={(note.type === "write" && note.isChosen) || undefined}
      role="dialog"
      aria-label={note.type === "write" ? "Passage comment" : "Comments on this passage"}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (text.trim() !== "") onSave();
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (isSaving || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onCancel();
      }}
    >
      {note.type === "choose" ? (
        <>
          <small>Comments on this passage</small>
          {note.comments.map((option) => (
            <button key={option.id} type="button" className="choice" onClick={() => {
              hasChosen.current = true;
              onChoose(option);
            }}>
              {option.text}
            </button>
          ))}
        </>
      ) : (
        <>
          {isLost && (
            <>
              <blockquote>{comment.quote}</blockquote>
              <small>{comment.entryId === null ? "From an earlier version of the brief." : "This passage is not in its place any more, so it is not marked."} The comment is still sent with these words.</small>
            </>
          )}
          <textarea
            aria-label="Comment"
            placeholder="Comment on this passage…"
            readOnly={isSaving}
            maxLength={maxMessageLength}
            value={text}
            onChange={({ target }) => {
              setText(target.value);
              onText(target.value);
            }}
            onKeyDown={(event) => {
              if (!isSendShortcut(event)) return;
              event.preventDefault();
              if (!event.repeat && text.trim() !== "") onSave();
            }}
            onCopy={(event) => {
              const { selectionStart, selectionEnd } = event.currentTarget;
              // Nothing is selected in the note, so the passage is what the person sees as selected.
              if (selectionStart !== selectionEnd) return;
              event.preventDefault();
              event.clipboardData.setData("text/plain", comment.quote);
            }}
          />
          {problem && <p role="alert">{problem}</p>}
          <footer>
            <button type="button" className="quiet" disabled={isSaving} onClick={onCancel}>
              Cancel <kbd>Esc</kbd>
            </button>
            {note.isNew && onSaveIdea && (
              <button type="button" className="quiet" disabled={isSaving} title="Keep this passage in Ideas, outside of your message" onClick={onSaveIdea}>
                Save idea
              </button>
            )}
            <button className="primary" disabled={isSaving || text.trim() === ""}>
              {note.isNew ? "Add comment" : "Update comment"} <kbd>{sendKey}</kbd>
            </button>
          </footer>
        </>
      )}
    </form>
  );
}

interface CommentChipsProps {
  comments: PassageComment[];
  disabled: boolean;
  onOpen: (comment: PassageComment) => void;
  onRemove: (comment: PassageComment) => void;
  /** More chips for the same row. `undefined` when there are none. */
  children?: ReactNode;
}

/** Lies over the empty end of the thread, so the text does not move when the first comment arrives. */
export function CommentChips({ comments, disabled, onOpen, onRemove, children }: CommentChipsProps) {
  const list = useRef<HTMLUListElement>(null);
  const known = useRef(new Set(comments.map(({ id }) => id)));
  useLayoutEffect(() => {
    const added = comments.findIndex(({ id }) => !known.current.has(id));
    known.current = new Set(comments.map(({ id }) => id));
    if (added !== -1) list.current?.children[added]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [comments]);

  const hasComments = comments.length > 0 || !!children;
  if (!hasComments) return null;
  return (
    <div className="comments">
      <div className="chips">
        {hasComments && (
          <ul ref={list} aria-label="Comments in this draft">
            {comments.map((comment) => (
              <li key={comment.id}>
                <button type="button" aria-label={`Edit comment: ${comment.text}`} title={comment.quote.slice(0, 300)} disabled={disabled} onClick={() => onOpen(comment)}>
                  <Icon name="comment" />
                  <span>{comment.isQuestion ? `${topicOf(comment.quote)} · ` : comment.entryId === null && "Brief · "}{comment.text}</span>
                </button>
                <button type="button" aria-label={`Remove comment: ${comment.text}`} title="Remove comment" disabled={disabled} onClick={() => onRemove(comment)}>
                  <Icon name="close" />
                </button>
              </li>
            ))}
            {children}
          </ul>
        )}
      </div>
    </div>
  );
}
