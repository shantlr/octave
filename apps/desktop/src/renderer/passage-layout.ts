import type { RefObject } from "react";

/** The conversation around the notes. */
export interface ThreadAccess {
  ref: RefObject<HTMLDivElement | null>;
  /** Where older messages continue. `null` when all of them are here. */
  older: number | null;
  loadOlder: () => Promise<boolean>;
  /** Keeps the text where it is, also when more arrives at the end. */
  hold: (isHeld: boolean) => void;
  scrollTo: (top: number) => void;
}

const gap = 8;
/** The chips lie over the end of the thread. */
const chipSpace = 44;

export function bringIntoView({ ref, scrollTo }: ThreadAccess, range: Range) {
  const thread = ref.current!;
  // Long lines of code, wide tables and long blocks of HTML scroll by themselves.
  const box = range.startContainer.parentElement!.closest("pre, .table");
  if (box && box.scrollHeight > box.clientHeight) {
    const [area, place] = [box.getBoundingClientRect(), range.getBoundingClientRect()];
    if (place.top < area.top + gap || place.bottom > area.bottom - gap) box.scrollTop += place.top - area.top - box.clientHeight * 0.3;
  }
  const view = thread.getBoundingClientRect();
  const passage = range.getBoundingClientRect();
  if (passage.top < view.top + gap || passage.bottom > view.bottom - chipSpace) scrollTo(thread.scrollTop + passage.top - view.top - thread.clientHeight * 0.3);
  if (!box) return;
  const { left, right } = box.getBoundingClientRect();
  const start = range.getClientRects()[0]?.left ?? left;
  if (start < left || start > right - gap) box.scrollLeft += start - left - 24;
}

/** Below the passage where there is room, otherwise above it, and never past the edges of what is visible. */
export function placeCard(card: HTMLElement, thread: HTMLElement, range: Range | undefined) {
  const column = card.offsetParent!.getBoundingClientRect();
  const pane = thread.getBoundingClientRect();
  const lowest = pane.bottom - chipSpace - card.offsetHeight;
  const passage = range?.getBoundingClientRect();
  const isVisible = passage && passage.bottom > pane.top && passage.top < pane.bottom;
  let top = lowest;
  let isAbove = false;
  if (passage) {
    const below = passage.bottom + gap;
    const above = passage.top - gap - card.offsetHeight;
    if (!isVisible || below <= lowest) top = below;
    else if (above >= pane.top + gap) [top, isAbove] = [above, true];
  }
  const left = Math.max(0, Math.min((passage?.left ?? column.left) - column.left, column.width - card.offsetWidth));
  card.style.left = `${left}px`;
  card.style.top = `${top - column.top}px`;
  // The entrance starts on the side of the passage and moves away from it.
  card.style.setProperty("--enter-from", isAbove ? "4px" : "-4px");
}
