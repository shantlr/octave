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
/** The chips lie over the end of the thread. This is more than its fade there. */
const chipSpace = 44;

/** How much of the top edge to leave free. A thread fades there, and says so with its scroll padding. The brief does not. */
const topSpace = (thread: Element) => Math.max(gap, parseFloat(getComputedStyle(thread).scrollPaddingTop) || 0);

/** Where readable text starts now. The fade grows with the first pixels of scrolling. */
const clearTop = (thread: Element) => thread.getBoundingClientRect().top + Math.min(topSpace(thread), gap + thread.scrollTop);

/** Moves the thread just far enough that a control is outside its fades. */
export function keepClear(thread: Element, control: Element) {
  const { top, bottom } = control.getBoundingClientRect();
  const above = clearTop(thread) - top;
  const below = bottom - thread.getBoundingClientRect().bottom + topSpace(thread);
  if (above > 0) thread.scrollTop -= above;
  else if (below > 0) thread.scrollTop += below;
}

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
  if (passage.top < clearTop(thread) || passage.bottom > view.bottom - chipSpace) {
    // A long passage starts higher, so that its end is in view as well.
    const offset = Math.max(topSpace(thread), Math.min(thread.clientHeight * 0.3, thread.clientHeight - chipSpace - passage.height));
    scrollTo(thread.scrollTop + passage.top - view.top - offset);
  }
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
    else if (above >= clearTop(thread)) [top, isAbove] = [above, true];
  }
  const left = Math.max(0, Math.min((passage?.left ?? column.left) - column.left, column.width - card.offsetWidth));
  card.style.left = `${left}px`;
  card.style.top = `${top - column.top}px`;
  // The entrance starts on the side of the passage and moves away from it.
  card.style.setProperty("--enter-from", isAbove ? "4px" : "-4px");
}
