import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import { isMac } from "./shortcuts.ts";
import { useFrameEscape } from "./studio/use-frame-escape.ts";
import { belongsElsewhere } from "./ui/keys.ts";
import { readPress } from "./ui/resolve.ts";

interface DismissiblePane {
  frame: RefObject<HTMLElement | null>;
  openedAt: number;
  close: () => void;
}

/** Every pane on screen that is not on its way out. Two can stand beside one conversation. */
const open = new Set<DismissiblePane>();

let openings = 0;
/** A place in the order in which panes were opened. Whatever keeps a pane open keeps it too, so a look at another discussion does not change the order. */
export const nextOpening = () => ++openings;

/** The one with the keyboard, and otherwise the one that was opened last. */
function paneFor(target: EventTarget | null) {
  // The expanded Studio hides what is beside it.
  const shown = [...open].filter(({ frame }) => frame.current?.checkVisibility({ visibilityProperty: true }));
  return shown.find(({ frame }) => target instanceof Node && frame.current!.contains(target)) ?? shown.sort((a, b) => b.openedAt - a.openedAt)[0];
}

/** When a page in a pane last reported Escape. */
let reportedAt = -1;

// One listener for all panes, so that one press never closes two.
// On the window, after the shortcuts: whatever else wants Escape goes first.
function escape(event: KeyboardEvent) {
  const press = readPress(event, isMac);
  if (press?.key !== "Escape" || press.mod || press.shift || press.repeat) return;
  // Closing a pane takes the focus out of its page, and the press that the main process reported can then arrive here as well.
  if (event.isTrusted && event.timeStamp <= reportedAt) return;
  if (document.fullscreenElement) {
    if (document.fullscreenElement instanceof HTMLVideoElement) {
      event.preventDefault();
      void document.exitFullscreen().catch(() => {});
    }
    return;
  }
  // The browser closes dialogs and popovers itself, after this event.
  if (belongsElsewhere(event.target instanceof Element ? event.target : document.body) || document.querySelector("dialog[open], :popover-open")) return;
  const pane = paneFor(event.target);
  if (!pane) return;
  event.preventDefault();
  pane.close();
}

interface PaneDismissalOptions {
  openedAt: number;
  /** It slides out, and counts as closed. */
  isLeaving?: boolean;
  onClose: () => void;
}

/**
 * What closing means for every pane beside a conversation. `RightPane` brings it along, and a pane with a frame of its own calls it.
 * Escape closes one from anywhere in the window, so what someone writes in it has to outlive it.
 */
export function usePaneDismissal(frame: RefObject<HTMLElement | null>, { openedAt, isLeaving = false, onClose }: PaneDismissalOptions) {
  // Read before a field in the pane can take the focus.
  const [opener] = useState(() => document.activeElement);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (isLeaving) return;
    const pane = { frame, openedAt, close: () => close() };
    if (open.size === 0) window.addEventListener("keydown", escape);
    open.add(pane);
    return () => {
      open.delete(pane);
      if (open.size === 0) window.removeEventListener("keydown", escape);
    };
  }, [frame, openedAt, isLeaving]);
  // A key like any other from here on, so whatever else wants it still goes first.
  useFrameEscape(frame, (page) => {
    if (page.closest("dialog, [popover]")) return;
    reportedAt = performance.now();
    // The pointer can open one while the page keeps the focus, and then the browser does not close it.
    const popover = document.querySelector<HTMLElement>(":popover-open");
    if (popover) popover.hidePopover();
    else page.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  /** The keyboard goes back to what opened the pane. Call it while the pane is still on the page. */
  return () => {
    if (frame.current!.contains(document.activeElement) && opener instanceof HTMLElement && opener !== document.body) opener.focus({ preventScroll: true });
  };
}
