import { useEffect, useEffectEvent } from "react";
import { Button } from "../ui/button.tsx";

export interface NoticeProps {
  text: string;
  isProblem: boolean;
  onUndo?: (() => Promise<unknown>) | undefined;
  onGone: () => void;
  disabled: boolean;
}

/** Long enough to read it and to reach the button. */
const visible = 7000;

/** What was done, with the way back. It goes by itself, and a problem stays until something else happens. */
export function KnowledgeNotice({ text, isProblem, onUndo, onGone, disabled }: NoticeProps) {
  const gone = useEffectEvent(onGone);
  useEffect(() => {
    if (isProblem) return;
    const timer = setTimeout(() => gone(), visible);
    return () => clearTimeout(timer);
  }, [text, isProblem]);
  return (
    <p className="knowledge-notice" role={isProblem ? "alert" : "status"}>
      <span>{text}</span>
      {onUndo && (
        <Button type="button" disabled={disabled} onClick={onUndo}>
          Undo
        </Button>
      )}
    </p>
  );
}
