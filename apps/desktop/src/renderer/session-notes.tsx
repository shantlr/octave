import { maxNoteLength, type Discussion } from "@octave/contracts";
import { useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import "./session-notes.css";
import { Icon } from "./controls.tsx";
import { ariaKeys, label, noteKey, send } from "./shortcuts.ts";
import { Popover } from "./ui/popover.tsx";
import { useWorkspaceStore } from "./workspace.ts";

/** One opening of the editor. A linked session has several rows, so it belongs to the row it was opened from. */
interface Opening {
  key: number;
  discussionId: string;
  row: Element;
}

export function useSessionNotes(stopped: boolean) {
  const [opening, setOpening] = useState<Opening>();
  const popover = useRef<HTMLDivElement>(null);
  const openings = useRef(0);

  function open(discussionId: string, within: Element) {
    const row = within.closest(".session-row");
    popover.current?.hidePopover();
    if (row) setOpening({ key: ++openings.current, discussionId, row });
  }

  return {
    hide: () => popover.current?.hidePopover(),
    /** For the list of all sessions. */
    openFromRow(event: MouseEvent) {
      const row = event.target instanceof Element ? event.target.closest(".session-row") : null;
      const discussionId = row?.querySelector<HTMLElement>(":scope > .discussion")?.dataset["session"];
      if (!row || !discussionId) return;
      event.preventDefault();
      const show = () => open(discussionId, row);
      // On macOS this arrives while the button is still down, and letting go would dismiss what has just opened.
      if (event.buttons) window.addEventListener("pointerup", () => setTimeout(show), { once: true });
      else show();
    },
    menuItem: (discussion: Discussion) => (
      <button ref={button => { if (button) button.autofocus = true; }} aria-keyshortcuts={ariaKeys(noteKey)} onClick={event => open(discussion.id, event.currentTarget)}>
        <Icon name="note" /> {discussion.note ? "Edit note" : "Add note"} <kbd aria-hidden>{label(noteKey)}</kbd>
      </button>
    ),
    preview: (discussion: Discussion) => <NotePreview discussion={discussion} onOpen={row => open(discussion.id, row)} />,
    editor: opening && (
      <NoteEditor key={opening.key} popover={popover} opening={opening} stopped={stopped}
        onClosed={() => setOpening(current => current === opening ? undefined : current)} />
    ),
  };
}

function NotePreview({ discussion, onOpen }: { discussion: Discussion; onOpen: (row: Element) => void }) {
  const draft = useWorkspaceStore(state => state.noteDrafts[discussion.id]);
  const text = draft ?? discussion.note;
  if (text === undefined) return null;
  const unsaved = draft !== undefined;
  return (
    <button type="button" className="note-preview" title={text} aria-label={`${unsaved ? "Unsaved session note" : "Session note"}: ${text}`} aria-haspopup="dialog" onClick={event => onOpen(event.currentTarget)}>
      {unsaved && <strong>Unsaved</strong>}
      <span>{text}</span>
    </button>
  );
}

function NoteEditor({ popover, opening, stopped, onClosed }: { popover: RefObject<HTMLDivElement | null>; opening: Opening; stopped: boolean; onClosed: () => void }) {
  const { discussionId, row } = opening;
  const saved = useWorkspaceStore(state => state.workspace?.discussions.find(({ id }) => id === discussionId)?.note) ?? "";
  const dispatch = useWorkspaceStore(state => state.dispatch);
  const [text, setText] = useState(() => useWorkspaceStore.getState().noteDrafts[discussionId] ?? saved);
  /** Set by Cancel and once the core has the text. Any other way to close keeps what was written. */
  const settled = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState("");
  const canSave = !stopped && text.trim() !== "";

  useLayoutEffect(() => {
    const element = popover.current!;
    function place() {
      const { right, top, bottom } = row.getBoundingClientRect();
      const fit = (value: number, space: number) => Math.max(8, Math.min(space - 8, value));
      element.style.left = `${fit(right + 8, innerWidth - element.offsetWidth)}px`;
      element.style.top = `${fit(innerWidth < 620 ? bottom + 4 : top, innerHeight - element.offsetHeight)}px`;
    }
    element.showPopover();
    place();
    field.current!.focus({ preventScroll: true });
    field.current!.setSelectionRange(field.current!.value.length, field.current!.value.length);
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [popover, row]);

  function close() {
    settled.current = true;
    popover.current?.hidePopover();
  }

  function keepText() {
    const isWritten = !settled.current && text.trim() !== "" && text !== saved;
    dispatch(isWritten ? { type: "note-draft", discussionId, text } : { type: "note-draft-done", discussionId });
  }

  async function save(next: string) {
    setError("");
    const result = await window.octave.saveSessionNote(discussionId, next).catch(() => undefined);
    if (result?.status !== "accepted") {
      setError(next ? "Could not save the note. Try again." : "Could not remove the note. Try again.");
      return;
    }
    dispatch({ type: "note-draft-done", discussionId, ...(next && { text: next }) });
    // The editor can have closed, or show another session, before the answer arrived. Text typed since then stays open.
    if (!field.current || (next && field.current.value !== next)) return;
    close();
    // The preview that opened the editor is gone.
    if (!next) row.querySelector<HTMLElement>(":scope > .discussion")?.focus({ preventScroll: true });
  }

  return (
    <Popover
      ref={popover}
      className="note-editor"
      role="dialog"
      aria-label="Session note"
      shortcuts={[{ ...send, editing: true, disabled: !canSave, run: () => void save(text) }]}
      onBeforeToggle={({ newState }) => { if (newState === "closed") keepText(); }}
      onToggle={({ newState }) => { if (newState === "closed") onClosed(); }}
    >
      <header><Icon name="note" /> Session note <small>Only you</small></header>
      <textarea ref={field} aria-label="Session note" placeholder="What do you want to remember?" maxLength={maxNoteLength} value={text} onChange={event => setText(event.target.value)} />
      {error && <p role="alert">{error}</p>}
      <footer>
        {saved && <button type="button" className="remove" disabled={stopped} onClick={() => void save("")}>Remove</button>}
        <button type="button" className="cancel" onClick={close}>Cancel</button>
        <button type="button" className="save" aria-keyshortcuts={ariaKeys(send)} disabled={!canSave} onClick={() => void save(text)}>Save</button>
      </footer>
    </Popover>
  );
}
