import type { Discussion } from "@octave/contracts";
import { useLayoutEffect, type RefObject } from "react";
import { Icon } from "../controls.tsx";
import type { StudioControl } from "./use-studio.ts";

interface StudioButtonProps {
  discussion: Discussion;
  control: StudioControl;
}

export function useStudioCursor({ discussion, control, message }: StudioButtonProps & { message: RefObject<HTMLTextAreaElement | null> }) {
  const { cursor, clearCursor } = control;
  useLayoutEffect(() => {
    if (cursor?.discussionId !== discussion.id || !message.current) return;
    message.current.focus();
    message.current.setSelectionRange(cursor.at, cursor.at);
    // The first line has the words of the person, and a long request would leave the end in view.
    message.current.scrollTop = 0;
    clearCursor();
  }, [cursor, clearCursor, discussion.id, message]);
}

export function StudioButton({ discussion, control }: StudioButtonProps) {
  return (
    <button type="button" className="quiet" aria-label="Design Studio" title="Design Studio" aria-pressed={control.isOpen(discussion.id)} onClick={() => control.toggle(discussion.id)}>
      <Icon name="studio" /> <span>Design Studio</span>
    </button>
  );
}
