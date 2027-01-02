import { maxMessageLength, type Idea } from "@octave/contracts";
import { useEffect, type KeyboardEvent, type ReactNode } from "react";
import { isSendShortcut } from "../shortcuts.ts";
import { ensureSaved, leaveNote, useWrittenNote, writeNote } from "./written-notes.ts";

interface NoteEditorProps {
  ideaId: string;
  projectId: string;
  /** Missing until the first words are saved. */
  idea: Idea | undefined;
  /** Started in the Ideabox just now. It is only kept when it has words. */
  isNew?: boolean;
  label: string;
  placeholder: string;
  disabled: boolean;
  children?: (state: { text: string; status: ReactNode }) => ReactNode;
}

/** One note that saves itself with every change. Give it the note's ID as its key. */
export function NoteEditor({ ideaId, projectId, idea, isNew = false, label, placeholder, disabled, children }: NoteEditorProps) {
  const written = useWrittenNote(ideaId);
  const text = written?.text ?? idea?.text ?? "";
  const state = written?.state ?? (idea ? "saved" : "new");
  const save = (value: string) => void writeNote(ideaId, projectId, value, idea !== undefined, isNew);
  useEffect(() => () => leaveNote(ideaId), [ideaId]);

  return (
    <>
      <textarea
        className="note-text"
        aria-label={label}
        placeholder={placeholder}
        maxLength={maxMessageLength}
        value={text}
        readOnly={disabled}
        onChange={({ target }) => save(target.value)}
        onKeyDown={(event: KeyboardEvent) => {
          if (!isSendShortcut(event)) return;
          event.preventDefault();
          // It saves itself. This only tries again when that failed.
          if (!event.repeat && !disabled) void ensureSaved(ideaId);
        }}
      />
      {children?.({
        text,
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
    </>
  );
}
