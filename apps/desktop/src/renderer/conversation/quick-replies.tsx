import type { KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../controls.tsx";
import { toggleReply } from "./selected-replies.ts";
import "./quick-replies.css";

interface QuickRepliesProps {
  /** Beneath the reply that offers them. */
  slot: HTMLElement;
  choices: readonly string[];
  selected: readonly string[];
  disabled: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  onSelect: (labels: readonly string[]) => void;
  /** The button that cleared them is gone. */
  onCleared: () => void;
}

/** Each one is chosen on its own, and nothing is sent before the person sends the message. */
export function QuickReplies({ slot, choices, selected, disabled, onKeyDown, onSelect, onCleared }: QuickRepliesProps) {
  return createPortal(
    <section className="quick-replies" aria-label="Quick replies" onKeyDown={onKeyDown}>
      <div className="quick-replies-line">
        <span>Choose any replies</span>
        {selected.length > 0 && (
          <button type="button" disabled={disabled} onClick={() => {
            onSelect([]);
            onCleared();
          }}>
            Clear selection
          </button>
        )}
      </div>
      <div className="quick-replies-choices">
        {choices.map((label) => (
          <button type="button" key={label} aria-pressed={selected.includes(label)} disabled={disabled} onClick={() => onSelect(toggleReply(selected, choices, label))}>
            <span>{selected.includes(label) && <Icon name="check" small />}</span>
            {label}
          </button>
        ))}
      </div>
    </section>,
    slot,
  );
}

/** Above the text of the message that they go along with. */
export function SelectedReplies({ labels, disabled, onKeyDown, onRemove }: { labels: readonly string[]; disabled: boolean; onKeyDown: (event: KeyboardEvent) => void; onRemove: (label: string) => void }) {
  if (labels.length === 0) return null;
  return (
    <div className="selected-replies" role="group" aria-label="Selected replies" onKeyDown={onKeyDown}>
      {labels.map((label) => (
        <button type="button" key={label} aria-label={`Remove ${label}`} disabled={disabled} onClick={() => onRemove(label)}>
          {label}
          <Icon name="close" small />
        </button>
      ))}
    </div>
  );
}
