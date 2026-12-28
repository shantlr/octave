import { useWorkspaceStore } from "../workspace.ts";
import { Popover } from "../ui/popover.tsx";
import type { Discussion } from "@octave/contracts";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Icon } from "../controls.tsx";
import { sendKey } from "../shortcuts.ts";
import { notesAround } from "./ideas-state.ts";
import { NoteEditor } from "./note-editor.tsx";
import type { Capture as CapturedNote, IdeasControl } from "./use-ideas.ts";
import { ensureSaved, hasUnsavedWords, useWrittenNote } from "./written-notes.ts";

interface ConversationToolsProps {
  discussion: Discussion;
  control: IdeasControl;
  coreStopped: boolean;
  message: RefObject<HTMLTextAreaElement | null>;
  onOpenIdea: (ideaId: string) => void;
  /** Switches for the other panes beside the discussion. */
  children?: ReactNode;
  /** Stands at the right end of the row. */
  end?: ReactNode;
}

/** One quiet line above the composer. It never touches the draft. */
export function ConversationTools({ discussion, control, coreStopped, message, onOpenIdea, children, end }: ConversationToolsProps) {
  const ideas = useWorkspaceStore(state => state.workspace!.ideas);
  const { linked, saved } = notesAround(ideas, discussion);
  const count = linked.length + saved.length;
  const linkedLabel = count === 1 ? "Linked idea" : `${count} linked ideas`;
  const receipt = control.receipt?.discussionId === discussion.id && saved.some(({ id }) => id === control.receipt!.ideaId) ? control.receipt : undefined;
  const capture = control.captures[discussion.id];
  const isUnsaved = useWrittenNote(capture?.ideaId)?.state === "failed";
  return (
    <div className="idea-tools">
      <Capture discussion={discussion} control={control} disabled={coreStopped} message={message} />
      <div role="group" aria-label="Beside the discussion" className="pane-switcher">
        {count > 0 && (
          <button type="button" className="quiet" aria-label={linkedLabel} title={linkedLabel} aria-pressed={control.isPaneOpen(discussion.id)} onClick={() => control.togglePane(discussion.id)}>
            <Icon name="idea" /> <span>{linkedLabel}</span>
          </button>
        )}
        {children}
      </div>
      {capture && isUnsaved && (
        <span role="alert">
          Your idea is not saved.
          <button type="button" className="quiet" disabled={coreStopped} onClick={() => void ensureSaved(capture.ideaId)}>
            Try again
          </button>
        </span>
      )}
      {receipt && !isUnsaved && (
        <span role="status">
          Saved to Ideas.
          <button type="button" className="quiet" onClick={() => onOpenIdea(receipt.ideaId)}>
            Open
          </button>
          <button type="button" className="quiet" disabled={coreStopped} onClick={() => void window.octave.ideas.remove(receipt.ideaId).catch(() => {})}>
            Undo
          </button>
        </span>
      )}
      {end}
    </div>
  );
}

type CaptureProps = Omit<ConversationToolsProps, "coreStopped" | "onOpenIdea" | "children" | "end"> & { disabled: boolean };

/** Writes a thought down without leaving the conversation. */
function Capture({ discussion, control, disabled, message }: CaptureProps) {
  const popoverId = useId();
  const card = useRef<HTMLDivElement>(null);
  /** The part of the draft that was selected when the button was pressed. */
  const selected = useRef("");
  const [note, setNote] = useState<CapturedNote>();

  const open = () => {
    control.setReceipt(undefined);
    const kept = control.captures[discussion.id];
    if (kept && hasUnsavedWords(kept.ideaId)) return setNote(kept);
    const entryId = useWorkspaceStore.getState().transcripts.get(discussion.id)?.ids.at(-1) ?? null;
    setNote({ ideaId: `idea-${crypto.randomUUID()}`, initial: selected.current, source: { discussionId: discussion.id, entryId, quote: selected.current, start: null } });
    selected.current = "";
  };
  const close = () => {
    if (note) {
      control.keepCapture(note);
      control.setReceipt({ discussionId: discussion.id, ideaId: note.ideaId });
    }
    setNote(undefined);
  };

  return (
    <>
      <button
        type="button"
        className="quiet"
        aria-label="Save idea"
        popoverTarget={popoverId}
        disabled={disabled}
        onPointerDown={() => {
          const field = message.current;
          selected.current = field && document.activeElement === field ? field.value.slice(field.selectionStart, field.selectionEnd).trim() : "";
        }}
      >
        <Icon name="plus" /> <span>Save idea</span>
      </button>
      <Popover id={popoverId} ref={card} className="popover capture" role="dialog" aria-label="Save idea" onToggle={({ newState }) => (newState === "open" ? open() : close())}>
        {note && (
          <NoteEditor
            key={note.ideaId}
            {...note}
            projectId={discussion.homeProjectId}
            idea={undefined}
            label="New idea"
            placeholder="What would you like to come back to?"
            autoFocus
            disabled={disabled}
            onSubmit={() => {
              card.current?.hidePopover();
              message.current?.focus();
            }}
          >
            {({ text, status, submit }) => (
              <footer>
                {status}
                <button type="button" className="primary" disabled={text.trim() === ""} onClick={submit}>
                  Done <kbd>{sendKey}</kbd>
                </button>
              </footer>
            )}
          </NoteEditor>
        )}
      </Popover>
    </>
  );
}
