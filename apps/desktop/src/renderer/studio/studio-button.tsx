import type { Discussion } from "@octave/contracts";
import { useLayoutEffect, type RefObject } from "react";
import { Icon } from "../controls.tsx";
import type { StudioControl } from "./use-studio.ts";

interface StudioButtonProps {
  discussion: Discussion;
  control: StudioControl;
  message: RefObject<HTMLTextAreaElement | null>;
}

/** Stands beside the button for linked ideas, because only one of the two panes is open. */
export function StudioButton({ discussion, control, message }: StudioButtonProps) {
  const { cursor, clearCursor } = control;
  useLayoutEffect(() => {
    if (cursor?.discussionId !== discussion.id || !message.current) return;
    // Wait until the composer is no longer inert behind Studio.
    const overlay = document.querySelector<HTMLDialogElement>(".studio-shell[open]");
    if (overlay) {
      overlay.requestClose();
      return;
    }
    message.current.focus();
    message.current.setSelectionRange(cursor.at, cursor.at);
    // The first line has the words of the person, and a long request would leave the end in view.
    message.current.scrollTop = 0;
    clearCursor();
  }, [cursor, clearCursor, discussion.id, message]);

  return (
    <button type="button" className="quiet" aria-label="Design Studio" title="Design Studio" aria-pressed={control.isOpen(discussion.id)} onClick={() => control.toggle(discussion.id)}>
      <Icon name="studio" /> <span>Design Studio</span>
    </button>
  );
}
