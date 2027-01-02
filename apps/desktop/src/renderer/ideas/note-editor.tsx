import type { Idea } from "@octave/contracts";
import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isSendShortcut } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import { useWorkspaceStore } from "../workspace.ts";
import { useIdeaAttachments } from "./attachments.tsx";
import { ensureSaved, leaveNote, useWrittenNote, writeNote, writtenNote } from "./written-notes.ts";

interface NoteEditorProps {
  ideaId: string;
  projectId: string;
  /** Missing until the first words are saved. */
  idea: Idea | undefined;
  /** Started in the Ideabox just now. It is only kept when it has words or files. */
  isNew?: boolean;
  label: string;
  placeholder: string;
  disabled: boolean;
  /** Where the key for attaching works, when that is more than the editor itself. */
  area?: RefObject<HTMLElement | null>;
  children?: (state: { text: string; status: ReactNode; attach: ReactNode }) => ReactNode;
}

/** One note that saves itself with every change. Give it the note's ID as its key. */
export function NoteEditor({ ideaId, projectId, idea, isNew = false, label, placeholder, disabled, area, children }: NoteEditorProps) {
  const own = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const written = useWrittenNote(ideaId);
  const text = written?.text ?? idea?.text ?? "";
  const state = written?.state ?? (idea ? "saved" : "new");
  const save = (value: string) => void writeNote(ideaId, projectId, value, idea !== undefined, isNew);
  useEffect(() => () => leaveNote(ideaId), [ideaId]);
  const attachments = useIdeaAttachments({
    place: ideaId,
    text,
    disabled,
    field,
    onEdit: save,
    onAdd: async (change) => {
      // The editor can be closed by now, and the idea can have other words or be gone.
      const known = useWorkspaceStore.getState().workspace?.ideas.notes.find(({ id }) => id === ideaId);
      if (known?.isRemoved && !writtenNote(ideaId)?.isNew) return false;
      const next = change(writtenNote(ideaId)?.text ?? known?.text ?? "");
      if (next !== undefined) void writeNote(ideaId, projectId, next, known !== undefined, isNew);
      return true;
    },
  });
  useShortcuts(area ?? own, [attachments.shortcut]);

  return (
    <div ref={own} className="idea-writing" {...attachments.events}>
      <textarea
        ref={field}
        className="note-text"
        aria-label={label}
        placeholder={placeholder}
        maxLength={attachments.maxLength}
        value={attachments.body}
        readOnly={disabled}
        onChange={({ target }) => attachments.edit(target.value)}
        onKeyDown={(event: KeyboardEvent) => {
          if (!isSendShortcut(event)) return;
          event.preventDefault();
          // It saves itself. This only tries again when that failed.
          if (!event.repeat && !disabled) void ensureSaved(ideaId);
        }}
      />
      {attachments.list}
      {children?.({
        text,
        attach: attachments.button,
        status:
          state === "failed" ? (
            <span role="alert">
              Not saved.{" "}
              <button type="button" className="quiet" onClick={() => save(text)}>
                Try again
              </button>
            </span>
          ) : (
            <span role="status">{state === "saved" ? "Saved" : state === "saving" ? "Saving…" : "Saves as you type"}</span>
          ),
      })}
    </div>
  );
}
