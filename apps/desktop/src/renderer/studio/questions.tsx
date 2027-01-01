import { useId, useLayoutEffect, useRef, useState } from "react";
import { useShortcuts } from "../ui/keys.ts";
import { SubmitButton } from "../ui/submit-button.tsx";
import type { StudioControl } from "./use-studio.ts";
import type { NotePlace } from "./map/use-stop-notes.ts";
import type { ReviewItem } from "./map/review-items.ts";

export function changeCount(items: ReviewItem[]) {
  return items.reduce((total, item) => total + item.fresh.reduce((sum, page) =>
    sum + Math.max(1, new Set(page.named.flatMap(group => group.changes.map(change => change.text))).size), 0), 0);
}

export function useQuestions(discussionId: string, control: StudioControl, disabled: boolean, reviewing = false, hidden = false) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const requested = useRef(false);
  const [quick, setQuick] = useState(false);
  const open = reviewing || quick;
  const close = () => {
    setQuick(false);
    button.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (hidden || reviewing) setQuick(false);
    if (!hidden && open && requested.current) document.getElementById(id)?.querySelector("button")?.focus({ preventScroll: true });
    requested.current = false;
  }, [open, hidden, reviewing, id]);
  const toggle = () => button.current?.click();
  useShortcuts("workspace", hidden ? [] : [{ key: "q", run: toggle }]);
  return {
    id, open, close,
    trigger: (count = 0, review?: () => void, fold?: () => void) => (
      <button ref={button} type="button" className="questions" aria-expanded={open} aria-controls={open ? id : undefined} title="Questions (Q)" aria-keyshortcuts="Q"
        onClick={() => {
          requested.current = !open;
          if (open) return reviewing ? fold?.() : close();
          if (review) review();
          else setQuick(true);
        }}>
        <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.6" aria-hidden="true"><rect x="1" y="2" width="14" height="12" rx="2" /><path d="M10 2v12" /></svg>
        Questions{count > 0 && <span>{count} {count === 1 ? "change" : "changes"}</span>}
      </button>
    ),
    panel: (place?: NotePlace) => {
      if (!quick || reviewing) return null;
      const words = place ? control.notes.textOf(place) : control.view(discussionId).generalNote ?? "";
      const write = (value: string) => place ? control.notes.write(place, value) : control.update(discussionId, () => ({ generalNote: value }));
      return (
        <section id={id} className="review-panel quick-note" aria-label="Questions">
          <div className="question-title"><b>{place?.spot?.name ?? place?.revision.title ?? "Discussion"}</b><button type="button" aria-label="Close questions" onClick={close}>×</button></div>
          <h3>No open questions</h3>
          <footer>
            <input aria-label={place ? "Screen note" : "General note to this discussion"} placeholder={place ? "Anything to change?" : "Add a general note…"} value={words} readOnly={disabled} onChange={event => write(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.parentElement?.querySelector("button")?.click();
                }
              }} />
            <SubmitButton type="button" shortcut={false} disabled={disabled || !words.trim()} onClick={() => control.sendNote(discussionId, place)}>Send</SubmitButton>
          </footer>
        </section>
      );
    },
  };
}
