import { useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import "./question-notice.css";

/**
 * Nobody may approve words that changed under their eyes. `isOpen` while there is nothing to approve yet, such as during a draft:
 * then whatever comes next counts as seen.
 */
export function useSeenText(text: string, isOpen: boolean) {
  const [seen, setSeen] = useState<string>();
  if (isOpen ? seen !== undefined : seen === undefined) setSeen(isOpen ? undefined : text);
  const hasChanged = !isOpen && seen !== undefined && seen !== text;
  return {
    hasChanged,
    confirm: () => setSeen(text),
    /** For a change that the person makes here. One of the agent before it stays unseen. */
    expect: (next: string) => {
      if (!hasChanged) setSeen(next);
    },
    /** For a whole text of the person, which takes the place of everything before. */
    write: setSeen as (next: string) => void,
  };
}

interface NoticeProps {
  id: string;
  button?: RefObject<HTMLButtonElement | null>;
  /** The button goes away with the notice. The keyboard goes on from the start. */
  next: RefObject<HTMLButtonElement | null>;
  onConfirm: () => void;
}

/** Stays until the person has looked at the new text. */
export function ChangeNotice({ id, button, next, onConfirm }: NoticeProps) {
  return (
    <section className="question-notice" aria-label="Change notice">
      <div id={id} role="status">
        <b>The brief changed while this was open.</b>
        <br />
        Check the new text before you start.
      </div>
      <button ref={button} type="button" onClick={() => {
        flushSync(onConfirm);
        next.current?.focus();
      }}>I checked it</button>
    </section>
  );
}
