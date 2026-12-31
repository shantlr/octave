import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type RefObject } from "react";
import { ResizeHandle } from "./resize-handle.tsx";
import { isMac } from "./shortcuts.ts";
import { useFrameEscape } from "./studio/use-frame-escape.ts";
import { belongsElsewhere } from "./ui/keys.ts";
import { readPress } from "./ui/resolve.ts";
import "./right-pane.css";

/** The conversation stays wide enough to read and write in. The styles keep to the same numbers. */
const conversationWidth = 320;
/** What stays in sight of the conversation beneath a pane, and what a pane gets however little that leaves. */
const inSight = 120;
const smallest = 280;

interface PaneMotion {
  /** It took the place of another pane or was already open, so it does not slide in. */
  isStill: boolean;
  /** It slides out, and counts as closed. */
  isLeaving: boolean;
  onGone: () => void;
}

/** Whether a pane and the conversation fit beside each other. The styles decide the same with a container query. */
export const hasRoomBeside = () => (document.querySelector(".stage")?.clientWidth ?? 0) >= 800;

/** Comes from what keeps the open pane, so that no pane has to pass it on. */
export const PaneMotion = createContext<PaneMotion>({ isStill: false, isLeaving: false, onGone: () => {} });

/** Whether it lies over the conversation. Only the styles decide that. */
const isOver = (pane: Element) => getComputedStyle(pane.closest(".right-pane")!).position === "absolute";

interface RightPaneProps extends Omit<ComponentProps<"aside">, "ref"> {
  ref?: RefObject<HTMLElement | null>;
  label?: string;
  resizeLabel: string;
  initialWidth: number;
  limits: { min: number; max: number };
  onWidth: (width: number) => Promise<unknown>;
  onClose: () => void;
}

/**
 * Every pane beside a conversation. It stands beside it while there is room, and lies over it otherwise.
 * The sidebar never moves for it, and the message field stays free.
 * Escape closes it from anywhere in the window, so what someone writes in it has to outlive it.
 */
export function RightPane({ ref, label, resizeLabel, initialWidth, limits, onWidth, onClose, children, ...rest }: RightPaneProps) {
  const { isStill, isLeaving, onGone } = useContext(PaneMotion);
  const frame = useRef<HTMLDivElement>(null);
  // Read before a field in the pane can take the focus.
  const [opener] = useState(() => document.activeElement);
  const width = useRef(initialWidth);
  const room = () => {
    const all = frame.current!.parentElement!.clientWidth;
    return isOver(frame.current!) ? Math.max(smallest, all - inSight) : all - conversationWidth - 1;
  };

  const reportGone = useEffectEvent(onGone);
  useLayoutEffect(() => {
    if (!isLeaving) return;
    if (frame.current!.contains(document.activeElement) && opener instanceof HTMLElement && opener !== document.body) opener.focus({ preventScroll: true });
    let isCurrent = true;
    // Without motion there is nothing to wait for.
    void Promise.allSettled(frame.current!.getAnimations().map(({ finished }) => finished)).then(() => isCurrent && reportGone());
    return () => {
      isCurrent = false;
    };
  }, [isLeaving, opener]);

  // On the window, after the shortcuts: whatever else wants Escape goes first.
  const escape = useEffectEvent((event: KeyboardEvent) => {
    const press = readPress(event, isMac);
    if (press?.key !== "Escape" || press.mod || press.shift || press.repeat || isLeaving) return;
    if (document.fullscreenElement) {
      if (document.fullscreenElement instanceof HTMLVideoElement) {
        event.preventDefault();
        void document.exitFullscreen().catch(() => {});
      }
      return;
    }
    // The browser closes dialogs and popovers itself, after this event.
    if (belongsElsewhere(event.target instanceof Element ? event.target : document.body) || document.querySelector("dialog[open], :popover-open")) return;
    event.preventDefault();
    onClose();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => escape(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  // A key like any other from here on, so whatever else wants it still goes first.
  useFrameEscape(frame, (page) => {
    if (page.closest("dialog, [popover]")) return;
    // The pointer can open one while the page keeps the focus, and then the browser does not close it.
    const popover = document.querySelector<HTMLElement>(":popover-open");
    if (popover) popover.hidePopover();
    else page.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });

  return (
    <div ref={frame} className="right-pane" data-still={isStill || undefined} data-leaving={isLeaving || undefined} inert={isLeaving} style={{ "--width": `${width.current}px` } as CSSProperties}>
      <ResizeHandle className="divider" label={resizeLabel} width={width} pane={frame} property="--width" limits={limits} side="right" room={room} save={onWidth} />
      <aside ref={ref} aria-label={label} {...rest}>
        {children}
      </aside>
    </div>
  );
}
