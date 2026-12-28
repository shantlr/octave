import { maxMessageLength, targetName, type DesignComment, type DesignRevision } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { receiverOf, receiversOf, type ThreadChoice } from "../conversation/threads.ts";
import { Icon } from "../controls.tsx";
import { Select } from "../select.tsx";
import "./comments.css";
import { isSendShortcut, sendKey } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import { useWorkspaceStore } from "../workspace.ts";
import { besideBox, pinPlaces } from "./comment-layout.ts";
import type { Box, Place } from "./inspector-messages.ts";
import type { DesignCommentsControl, DesignNote } from "./use-design-comments.ts";
import { useInspector } from "./use-inspector.ts";

/** How the page of a preview lies in its area. */
export interface FrameView {
  frame: RefObject<HTMLIFrameElement | null>;
  hasScripts: boolean;
  loads: number;
  scale: number;
  /** Where the page is seen, in the area. */
  screen: Box;
  area: { width: number; height: number };
}

interface CommentLayerProps extends FrameView {
  revision: DesignRevision;
  /** All that wait in a draft. Those of every thread have a pin, because the threads share the mockups. */
  comments: DesignComment[];
  control: DesignCommentsControl;
  disabled: boolean;
  onSend: () => void;
}

const steps = { ArrowUp: "parent", ArrowDown: "child", ArrowRight: "next", ArrowLeft: "previous" } as const;

/** Lies over the page while someone comments. The page gets no pointer then, so nothing in it is pressed by accident. */
export function CommentLayer({ revision, comments, control, disabled, onSend, frame, hasScripts, loads, scale, screen, area }: CommentLayerProps) {
  const { discussionId } = revision;
  const isOn = control.isOn(discussionId) && !disabled;
  const own = comments.filter(({ revisionId }) => revisionId === revision.id);
  const discussions = useWorkspaceStore((state) => state.workspace!.discussions);
  const open = control.note(discussionId);
  const note = open?.comment.revisionId === revision.id ? open : undefined;
  const surface = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<{ trail: string[]; box: Box }>();
  const [places, setPlaces] = useState<Record<string, Place>>({});
  const digest = revision.studio?.digest ?? null;
  const watched = [...own, ...(note?.isNew ? [note.comment] : [])].map(({ id, target, digest: before }) => ({ id, target, isChanged: before !== digest }));

  const toggle = (next = !isOn) => {
    if (disabled) return;
    control.setOn(discussionId, next);
  };
  const ask = useInspector({
    frame,
    hasScripts,
    isOn,
    loads,
    watched,
    onReply: (reply) => {
      // Only a page that someone works in can have got the key. Otherwise, a page could keep switching this on.
      if (reply.type === "toggle") return isOn || document.activeElement !== frame.current ? undefined : toggle(true);
      if (!isOn) return;
      if (reply.type === "selected") setSelected(reply.trail && reply.box ? { trail: reply.trail, box: reply.box } : undefined);
      if (reply.type === "places") setPlaces(reply.places);
      // A page with scripts could send this by itself. Only an answer to a click counts.
      if (reply.type === "picked" && reply.requestId === pendingPick.current) {
        pendingPick.current = undefined;
        if (reply.target) void control.comment(revision, reply.target);
      }
    },
  });
  const pendingPick = useRef<string | undefined>(undefined);
  const pick = () => {
    pendingPick.current = crypto.randomUUID();
    ask({ type: "pick", requestId: pendingPick.current });
  };

  useShortcuts("workspace", disabled ? [] : [
    { key: "c", run: () => toggle(!isOn) },
    ...(isOn ? [{ key: "Escape", run: () => toggle(false) }] : []),
  ]);

  // Only when the person starts or closes a note. A discussion that opens in this state leaves the focus where it is.
  const before = useRef({ isOn, noteId: note?.comment.id });
  useEffect(() => {
    const last = before.current;
    before.current = { isOn, noteId: note?.comment.id };
    const hasStarted = isOn && !last.isOn;
    // A click elsewhere can have closed the note. The focus belongs there then.
    const hasClosed = isOn && last.noteId !== undefined && document.activeElement === document.body;
    if (!note && (hasStarted || hasClosed)) surface.current?.focus({ preventScroll: true });
    if (!isOn && last.isOn) {
      setSelected(undefined);
      setPlaces({});
      pendingPick.current = undefined;
    }
  }, [isOn, note?.comment.id]);

  const wantedId = control.wanted?.id;
  useEffect(() => {
    if (isOn && wantedId !== undefined && own.some(({ id }) => id === wantedId)) ask({ type: "reveal", id: wantedId });
    // A page that is still loading gets there with its first places.
  }, [isOn, control.wanted, loads, Object.keys(places).includes(wantedId ?? "")]);

  // The pane or the discussion goes away. The words are saved as with a click elsewhere.
  const leave = useRef(() => {});
  leave.current = () => void control.keep(discussionId);
  useEffect(() => () => leave.current(), []);

  if (!isOn) return null;
  const toArea = ({ x, y, width, height }: Box): Box => ({ x: x * scale + screen.x, y: y * scale + screen.y, width: width * scale, height: height * scale });
  const at = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
    const { x, y } = surface.current!.getBoundingClientRect();
    return { x: (clientX - x - screen.x) / scale, y: (clientY - y - screen.y) / scale };
  };
  const press = (event: KeyboardEvent) => {
    if (isSendShortcut(event)) {
      event.preventDefault();
      if (event.repeat) return;
      if (note) void control.keep(discussionId, true);
      else onSend();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const to = steps[event.key as keyof typeof steps];
    if (to) ask({ type: "step", to });
    else if (event.key === "Enter" && selected && !event.repeat) pick();
    else return;
    event.preventDefault();
  };
  const pins = pinPlaces(own.map(({ id }) => places[id]).map((place) => (typeof place === "object" ? toArea(place) : undefined)), screen);
  const notePlace = note && places[note.comment.id];
  const noteBox = typeof notePlace === "object" ? toArea(notePlace) : undefined;
  const box = selected && toArea(selected.box);
  const onScreen = ({ x, y, width, height }: Box) => ({ left: x - screen.x, top: y - screen.y, width, height });

  return (
    <div className="comment-layer">
      <div
        ref={surface}
        className="comment-surface"
        role="application"
        aria-label="Comment on the mockup"
        aria-description="Arrow keys move between elements. Enter comments on the selected one. Escape leaves."
        tabIndex={0}
        onKeyDown={press}
        onPointerMove={(event: PointerEvent) => ask({ type: "point", ...at(event) })}
        onPointerLeave={() => ask({ type: "leave" })}
        onClick={pick}
        onWheel={(event) => {
          if (!event.ctrlKey) ask({ type: "scroll", ...at(event), dx: event.deltaX / scale, dy: event.deltaY / scale });
        }}
      />
      {/* An element can go on far beyond the screen that shows it. */}
      <div className="comment-screen" style={{ left: screen.x, top: screen.y, width: screen.width, height: screen.height }}>
        {noteBox && <div className="comment-box" data-open style={onScreen(noteBox)} />}
        {box && <div className="comment-box" style={onScreen(box)} />}
      </div>
      {box && !note && <Trail trail={selected.trail} box={box} area={area} />}
      {own.map((comment, index) => {
        const pin = pins[index];
        return (
          pin && (
            <button
              key={comment.id}
              type="button"
              className="comment-pin"
              style={{ left: pin.x, top: pin.y }}
              aria-label={`Comment ${index + 1} on ${targetName(comment.target)}: ${comment.text}`}
              aria-current={comment.id === note?.comment.id}
              title={comment.text}
              onClick={() => void control.open(comment)}
            >
              {index + 1}
            </button>
          )
        );
      })}
      {note && (
        <NoteEditor
          key={note.comment.id}
          note={note}
          number={note.isNew ? own.length + 1 : own.findIndex(({ id }) => id === note.comment.id) + 1}
          isLost={notePlace === "lost"}
          box={noteBox}
          area={area}
          threads={receiversOf(discussions, discussionId)}
          onThread={(threadId) => control.choose(discussionId, threadId)}
          onWrite={(words) => control.write(discussionId, words)}
          onSave={() => void control.keep(discussionId, true)}
          onCancel={() => control.cancel(discussionId)}
          onLeave={() => void control.keep(discussionId)}
          onDelete={() => void control.remove(note.comment)}
        />
      )}
    </div>
  );
}

/** Where the selection is on the page. Three names are enough to tell. */
function Trail({ trail, box, area }: { trail: string[]; box: Box; area: FrameView["area"] }) {
  const label = useRef<HTMLParagraphElement>(null);
  const [width, setWidth] = useState(0);
  const names = trail.slice(-3);
  useLayoutEffect(() => setWidth(label.current!.offsetWidth), [names.join()]);
  const height = 26;
  const y = box.y >= height + 6 ? box.y - height - 6 : box.y + box.height + height + 6 < area.height ? box.y + box.height + 6 : 6;
  return (
    <p ref={label} className="comment-trail" role="status" style={{ left: Math.max(6, Math.min(box.x, area.width - width - 6)), top: y }}>
      {names.map((name, index) => (
        <span key={index}>{name}</span>
      ))}
    </p>
  );
}

interface NoteEditorProps {
  note: DesignNote;
  number: number;
  isLost: boolean;
  box: Box | undefined;
  area: FrameView["area"];
  /** Where the comment can go. */
  threads: [ThreadChoice, ...ThreadChoice[]];
  onThread: (threadId: string) => void;
  onWrite: (words: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onLeave: () => void;
  onDelete: () => void;
}

function NoteEditor({ note, number, isLost, box, area, threads, onThread, onWrite, onSave, onCancel, onLeave, onDelete }: NoteEditorProps) {
  const { comment, isNew, words, problem, isSaving } = note;
  const card = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [size, setSize] = useState({ width: 312, height: 190 });
  useLayoutEffect(() => {
    field.current!.focus({ preventScroll: true });
    field.current!.setSelectionRange(words.length, words.length);
    const observer = new ResizeObserver(() => setSize({ width: card.current!.offsetWidth, height: card.current!.offsetHeight }));
    observer.observe(card.current!);
    return () => observer.disconnect();
  }, []);
  const { x, y } = besideBox(box, size, area);
  const isEmpty = words.trim() === "";
  return (
    <form
      ref={card}
      className="comment-note"
      role="dialog"
      aria-label={`Comment on ${targetName(comment.target)}`}
      style={{ left: x, top: y }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!isEmpty) onSave();
      }}
      onKeyDown={(event) => {
        if (isSendShortcut(event)) {
          event.preventDefault();
          if (!event.repeat && !isEmpty && !isSaving) onSave();
          return;
        }
        // The list of threads closes first.
        if (event.defaultPrevented || isSaving || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onCancel();
      }}
      // Another window can take the focus as well, and gives it back. The threads share the Studio, so the note stays open while someone looks into another one.
      onBlur={({ relatedTarget, currentTarget }) => {
        if (relatedTarget && !currentTarget.contains(relatedTarget) && !relatedTarget.closest(".comment-layer, .focus-tabs")) onLeave();
      }}
    >
      <header>
        <span className="comment-number">{number}</span>
        <strong title={comment.target.trail.join(" › ")}>{targetName(comment.target)}</strong>
        <button type="button" className="quiet" aria-label="Close comment" title="Close and keep what is written" disabled={isSaving} onClick={onLeave}>
          <Icon name="close" />
        </button>
      </header>
      {isLost && <small>This element is not on the page any more. The comment is still sent with its description.</small>}
      <textarea
        ref={field}
        aria-label="Comment on element"
        placeholder="What would you change?"
        maxLength={maxMessageLength}
        readOnly={isSaving}
        value={words}
        onChange={({ target }) => onWrite(target.value)}
      />
      {threads.length > 1 && (
        <div className="comment-thread">
          Send to
          <Select label="Send to" compact={{}} value={receiverOf(threads, note.threadId).id} options={threads.map(({ id, name }) => ({ value: id, label: name }))} disabled={isSaving} onChange={onThread} />
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
      <footer>
        {!isNew && (
          <button type="button" className="quiet danger" disabled={isSaving} onClick={onDelete}>
            Delete
          </button>
        )}
        <button type="button" className="quiet cancel" title="Throw away what is written (Esc)" disabled={isSaving} onClick={onCancel}>
          Cancel
        </button>
        <button className="primary" disabled={isSaving || isEmpty}>
          Send comment <kbd>{sendKey}</kbd>
        </button>
      </footer>
    </form>
  );
}
