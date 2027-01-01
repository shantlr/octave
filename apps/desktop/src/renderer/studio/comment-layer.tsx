import { isWholeScreen, maxMessageLength, markName, marksOf, targetName, type DesignComment, type DesignRevision } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { receiverOf, receiversOf, type ThreadChoice } from "../conversation/threads.ts";
import { Icon } from "../controls.tsx";
import { Select } from "../select.tsx";
import "./comments.css";
import { isSendShortcut } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import { Button } from "../ui/button.tsx";
import { Form } from "../ui/form.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { useWorkspaceStore } from "../workspace.ts";
import { besideBox, pinPlaces } from "./comment-layout.ts";
import type { Box, Place } from "./inspector-messages.ts";
import type { DesignCommentsControl, DesignNote } from "./use-design-comments.ts";
import { useCommentGesture } from "./use-comment-gesture.ts";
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
  /** Set on the map, where the page is one of many and the person can point at any of them. */
  map?: MapLayer;
}

interface MapLayer {
  /** Whether the pointer is over this page, and close enough to hit its parts. */
  onPoint: (event: { clientX: number; clientY: number }) => boolean;
  /** Counts the comments of the whole map. */
  numbers: ReadonlyMap<string, number>;
  /** A click from before the page was there, in its pixels. */
  clicked: { x: number; y: number } | undefined;
  onClicked: () => void;
  hasPage: boolean;
  /** The open note is about a part of a page. The map shows any other. */
  isPageNote: boolean;
}

const steps = { ArrowUp: "parent", ArrowDown: "child", ArrowRight: "next", ArrowLeft: "previous" } as const;

/** Lies over the page while someone comments. The page gets no pointer then, so nothing in it is pressed by accident. */
export function CommentLayer({ revision, comments, control, disabled, onSend, map, frame, hasScripts, loads, scale, screen, area }: CommentLayerProps) {
  const { discussionId } = revision;
  const isOn = control.isOn(discussionId) && !disabled;
  // A place on the map is on no page. A comment on the whole screen is one here, but the map has its own pin for it.
  const own = comments.filter(({ revisionId, target }) => revisionId === revision.id && !("spot" in target) && !(map && isWholeScreen(target)));
  const discussions = useWorkspaceStore((state) => state.workspace!.discussions);
  const open = control.note(discussionId);
  const note = open?.comment.revisionId === revision.id && !("spot" in open.comment.target) && (!map || map.isPageNote) ? open : undefined;
  const numberOf = (id: string, index: number) => map?.numbers.get(id) ?? index + 1;
  const surface = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<{ trail: string[]; box: Box }>();
  const [places, setPlaces] = useState<Record<string, Place>>({});
  const digest = revision.studio?.digest ?? null;
  const watched = [...own.filter(c => c.id !== note?.comment.id), ...(note ? [note.comment] : [])].flatMap(comment =>
    (comment === note?.comment ? note.marks : marksOf(comment.target)).map((target, i) => ({
      id: i ? `${comment.id}:${i}` : comment.id, target, isChanged: comment.digest !== digest,
    }))
  );

  const toggle = (next = !isOn) => {
    if (disabled) return;
    control.setOn(discussionId, next);
  };
  const { ask, inspectDrawing } = useInspector({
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

  const at = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
    const { x, y } = surface.current!.getBoundingClientRect();
    return { x: (clientX - x - screen.x) / scale, y: (clientY - y - screen.y) / scale };
  };
  const viewport = typeof places.viewport === "object" ? places.viewport : { x: 0, y: 0, width: Math.round(screen.width / scale), height: Math.round(screen.height / scale) };
  const gesture = useCommentGesture(isOn && !note?.isSaving, viewport, at, pick, drawing => {
    ask({ type: "leave" });
    void control.comment(revision, drawing, inspectDrawing(drawing));
  });
  const cancel = () => {
    const drafting = open || gesture.drag.current || pendingPick.current;
    gesture.cancel();
    ask({ type: "leave" });
    pendingPick.current = undefined;
    if (!drafting) toggle(false);
    else if (!open?.isSaving) control.cancel(discussionId);
  };

  useShortcuts("workspace", disabled ? [] : [
    { key: "c", run: () => toggle(!isOn) },
    // From a text field elsewhere, it ends the mode, but never throws away a comment that is open.
    ...(isOn ? [{ key: "Escape", editing: !open, run: cancel }] : []),
  ]);
  // A stroke goes before everything else that Escape could end.
  useShortcuts("interaction", gesture.ink ? [{ key: "Escape", editing: true, run: cancel }] : []);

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
  // On the map, the same layer goes on with another page.
  useEffect(() => {
    setSelected(undefined);
    setPlaces({});
    pendingPick.current = undefined;
  }, [revision.id]);
  const isLoaded = map?.hasPage && places.viewport !== undefined;
  const { x: clickedX, y: clickedY } = map?.clicked ?? {};
  useEffect(() => {
    if (!isOn || !isLoaded || clickedX === undefined || clickedY === undefined) return;
    ask({ type: "point", x: clickedX, y: clickedY });
    pick();
    map!.onClicked();
  }, [isOn, isLoaded, clickedX, clickedY]);
  useEffect(() => () => leave.current(), []);

  if (!isOn) return null;
  const toArea = ({ x, y, width, height }: Box): Box => ({ x: x * scale + screen.x, y: y * scale + screen.y, width: width * scale, height: height * scale });
  const press = (event: KeyboardEvent) => {
    if (gesture.drag.current) return;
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
  const marks = note?.marks ?? [];
  const activePlaces = marks.map((_, i) => i ? places[`${note!.comment.id}:${i}`] : notePlace);
  const strokes = marks.flatMap((mark, i) => "points" in mark && activePlaces[i] !== "lost" ? [mark.points] : []);
  const hoveringMark = selected && activePlaces.some(p => typeof p === "object" && p.x === selected.box.x && p.y === selected.box.y && p.width === selected.box.width && p.height === selected.box.height);
  const box = !gesture.ink && !hoveringMark && selected && toArea(selected.box);
  const onScreen = ({ x, y, width, height }: Box) => ({ left: x - screen.x, top: y - screen.y, width, height });

  return (
    <div className="comment-layer">
      <div
        ref={surface}
        className="comment-surface" data-drawing={gesture.ink ? "" : undefined}
        role="application"
        aria-label="Comment on the mockup"
        aria-description="Arrow keys move between elements. Enter comments on the selected one. Drag to draw. Escape cancels a comment or leaves."
        tabIndex={0}
        onKeyDown={press}
        onPointerDown={event => {
          if (map && !map.onPoint(event)) return;
          gesture.down(event);
          // Everywhere else a drag moves the map.
          if (map && gesture.drag.current) event.stopPropagation();
          if (gesture.drag.current?.id === event.pointerId) ask({ type: "point", ...at(event) });
        }}
        onPointerMove={(event: PointerEvent) => gesture.drag.current ? gesture.move(event) : map && !map.onPoint(event) ? ask({ type: "leave" }) : ask({ type: "point", ...at(event) })}
        onPointerLeave={() => ask({ type: "leave" })}
        onPointerUp={gesture.up}
        onLostPointerCapture={event => {
          if (gesture.drag.current?.id === event.pointerId) gesture.cancel();
        }}
        onPointerCancel={event => { if (gesture.drag.current?.id === event.pointerId) gesture.cancel(); }}
        onWheel={(event) => {
          if (map) return;
          if (!gesture.drag.current && !event.ctrlKey) ask({ type: "scroll", ...at(event), dx: event.deltaX / scale, dy: event.deltaY / scale });
        }}
      />
      {/* An element can go on far beyond the screen that shows it. */}
      <div className="comment-screen" style={{ left: screen.x, top: screen.y, width: screen.width, height: screen.height }}>
        {!gesture.ink && marks.map((mark, i) => {
          const place = activePlaces[i];
          return "selector" in mark && typeof place === "object" && <div key={i} className="comment-box" data-open style={onScreen(toArea(place))} />;
        })}
        <svg className="comment-ink" width="100%" height="100%">
          {[...strokes, ...(gesture.ink ? [gesture.ink] : [])].map((points, i) =>
            <polyline key={i} points={points.map(([x, y]) => `${(x - viewport.x) * scale},${(y - viewport.y) * scale}`).join(" ")} />
          )}
        </svg>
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
              aria-label={`Comment ${numberOf(comment.id, index)} on ${targetName(comment.target)}: ${comment.text}`}
              aria-current={comment.id === note?.comment.id}
              title={comment.text}
              onClick={() => void control.open(comment)}
            >
              {numberOf(comment.id, index)}
            </button>
          )
        );
      })}
      {note && (
        <NoteEditor
          key={note.comment.id}
          note={note}
          number={note.isNew ? (map?.numbers.size ?? own.length) + 1 : numberOf(note.comment.id, own.findIndex(({ id }) => id === note.comment.id))}
          isLost={activePlaces.includes("lost")}
          box={noteBox}
          area={area}
          threads={receiversOf(discussions, discussionId)}
          onThread={(threadId) => control.choose(discussionId, threadId)}
          onWrite={(words) => control.write(discussionId, words)}
          onSave={() => control.keep(discussionId, true)}
          onCancel={cancel}
          onDetach={i => control.detach(discussionId, i)}
          onUndo={() => control.undo(discussionId)}
          onLeave={() => control.keep(discussionId)}
          onDelete={() => control.remove(note.comment)}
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
  /** Beside this point, instead of the usual place. */
  at?: { x: number; y: number };
  area: FrameView["area"];
  /** Where the comment can go. */
  threads: [ThreadChoice, ...ThreadChoice[]];
  onThread: (threadId: string) => void;
  onWrite: (words: string) => void;
  onSave: () => Promise<unknown>;
  onCancel: () => void;
  /** Missing for a place that is all that the comment is about. */
  onDetach: ((i: number) => void) | undefined;
  onUndo: () => void;
  onLeave: () => Promise<unknown>;
  onDelete: () => Promise<unknown>;
}

export function NoteEditor({ note, number, isLost, box, at, area, threads, onThread, onWrite, onSave, onCancel, onDetach, onUndo, onLeave, onDelete }: NoteEditorProps) {
  const { marks, isNew, words, problem, isSaving } = note;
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
  const within = (value: number, size: number, room: number) => Math.max(8, Math.min(value, room - size - 8));
  const { x, y } = at ? { x: within(at.x, size.width, area.width), y: within(at.y, size.height, area.height) } : besideBox(box && box.y + box.height > area.height - size.height - 16 ? box : undefined, size, area);
  const isEmpty = !marks.length || words.trim() === "";
  return (
    <Form
      ref={card}
      className="comment-note"
      role="dialog"
      aria-label={`Comment on ${marks.map(markName).join(" + ") || "mockup"}`}
      style={{ left: x, top: y }}
      onSubmit={() => !isEmpty && onSave()}
      onKeyDown={(event) => {
        // The list of threads closes first.
        if (event.defaultPrevented || isSaving || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (!event.repeat) onCancel();
      }}
      // Another window can take the focus as well, and gives it back. The threads share the Studio, so the note stays open while someone looks into another one.
      onBlur={({ relatedTarget, currentTarget }) => {
        if (relatedTarget && !currentTarget.contains(relatedTarget) && !relatedTarget.closest(".comment-layer, .focus-tabs")) void onLeave();
      }}
    >
      <header>
        <span className="comment-number">{number}</span>
        <strong>{marks.length ? `${marks.length} target${marks.length === 1 ? "" : "s"}` : "Select a target"}</strong>
        <button type="button" className="quiet" disabled={isSaving || !note.history.length} onClick={onUndo}><Icon name="undo" /> Undo</button>
        <Button type="button" className="quiet" aria-label="Close comment" title="Close and keep what is written" disabled={isSaving} onClick={onLeave}>
          <Icon name="close" />
        </Button>
      </header>
      <div className="comment-targets">
        {marks.map((mark, i) => (
          <button key={i} type="button" disabled={isSaving || !onDetach} title={"trail" in mark ? mark.trail.join(" › ") : "spot" in mark ? mark.name : `Drawing ${i + 1}`} aria-label={`Remove ${markName(mark)}`} onClick={() => onDetach?.(i)}>
            <span>{markName(mark)}</span> {onDetach && <Icon name="close" small />}
          </button>
        ))}
      </div>
      {isLost && <small>{marks.some(mark => "points" in mark) ? "The page has changed since this drawing." : "This element is not on the page any more."} The comment is still sent with its description.</small>}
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
          <Button type="button" className="quiet danger" disabled={isSaving} onClick={onDelete}>
            Delete
          </Button>
        )}
        <button type="button" className="quiet cancel" title="Throw away what is written (Esc)" disabled={isSaving} onClick={onCancel}>
          Cancel
        </button>
        <SubmitButton disabled={isSaving || isEmpty}>Send comment</SubmitButton>
      </footer>
    </Form>
  );
}
