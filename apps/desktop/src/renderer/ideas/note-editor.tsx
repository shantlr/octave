import { maxMessageLength, type Idea, type IdeaSource } from "@octave/contracts";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { isSendShortcut } from "../shortcuts.ts";
import { ensureSaved, useWrittenNote, writeNote } from "./written-notes.ts";

interface NoteEditorProps {
  ideaId: string;
  projectId: string;
  /** Missing until the first words are saved. */
  idea: Idea | undefined;
  /** Where a new note comes from. */
  source?: IdeaSource;
  /** The first words of a new note. */
  initial?: string;
  label: string;
  placeholder: string;
  autoFocus?: boolean;
  disabled: boolean;
  /** Waits for the last words to be saved. */
  onSubmit: () => void;
  children?: (state: { text: string; status: ReactNode; submit: () => void }) => ReactNode;
}

/** One note that saves itself with every change. Give it the note's ID as its key. */
export function NoteEditor({ ideaId, projectId, idea, source, initial = "", label, placeholder, autoFocus = false, disabled, onSubmit, children }: NoteEditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const written = useWrittenNote(ideaId);
  const text = written?.text ?? idea?.text ?? initial;
  const state = written?.state ?? (idea ? "saved" : "new");
  const save = (value: string) => void writeNote(ideaId, projectId, value, source ?? null, idea !== undefined);

  const submit = async () => {
    if (disabled || text.trim() === "") return;
    // Also the words that were filled in.
    if (!idea && !written) save(text);
    if (await ensureSaved(ideaId) && field.current) onSubmit();
  };

  return (
    <>
      <textarea
        ref={field}
        className="note-text"
        aria-label={label}
        placeholder={placeholder}
        autoFocus={autoFocus}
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
