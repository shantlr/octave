import { maxMessageLength, type Idea } from "@octave/contracts";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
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
  /** Waits for the last words to be saved. */
  onSubmit: () => void;
  children?: (state: { text: string; status: ReactNode; submit: () => void }) => ReactNode;
}

/** One note that saves itself with every change. Give it the note's ID as its key. */
export function NoteEditor({ ideaId, projectId, idea, isNew = false, label, placeholder, disabled, onSubmit, children }: NoteEditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const written = useWrittenNote(ideaId);
  const text = written?.text ?? idea?.text ?? "";
  const state = written?.state ?? (idea ? "saved" : "new");
  const save = (value: string) => void writeNote(ideaId, projectId, value, idea !== undefined, isNew);
  useEffect(() => () => leaveNote(ideaId), [ideaId]);

  const submit = async () => {
    if (disabled || text.trim() === "") return;
    if (await ensureSaved(ideaId) && field.current) onSubmit();
  };

  return (
    <>
      <textarea
        ref={field}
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
          if (!event.repeat) void submit();
        }}
      />
      {children?.({
        text,
        submit: () => void submit(),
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
