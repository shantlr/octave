import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type RefObject } from "react";
import { useResizableWidth } from "./resize.ts";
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

/** Comes from what keeps the open pane, so that no pane has to pass it on. */
export const PaneMotion = createContext<PaneMotion>({ isStill: false, isLeaving: false, onGone: () => {} });

/** Whether it lies over the conversation. Only the styles decide that. */
export const isOver = (pane: Element) => getComputedStyle(pane.closest(".right-pane")!).position === "absolute";

const editing = "input, textarea, select, [contenteditable]:not([contenteditable=false])";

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
 */
export function RightPane({ ref, label, resizeLabel, initialWidth, limits, onWidth, onClose, children, ...rest }: RightPaneProps) {
  const { isStill, isLeaving, onGone } = useContext(PaneMotion);
  const frame = useRef<HTMLDivElement>(null);
  // Read before a field in the pane can take the focus.
  const [opener] = useState(() => document.activeElement);
  const { width, dividerProps } = useResizableWidth({
    label: resizeLabel,
    initial: initialWidth,
    limits,
    side: "right",
    save: onWidth,
    room: () => {
      const all = frame.current!.parentElement!.clientWidth;
      return isOver(frame.current!) ? Math.max(smallest, all - inSight) : all - conversationWidth - 1;
    },
  });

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
  const closeOver = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.isComposing || isLeaving) return;
    const target = event.target as Element;
    if (!frame.current!.contains(target) || target.matches(editing) || document.querySelector("dialog[open], :popover-open") || !isOver(frame.current!)) return;
    event.preventDefault();
    onClose();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => closeOver(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <div ref={frame} className="right-pane" data-still={isStill || undefined} data-leaving={isLeaving || undefined} inert={isLeaving} style={{ "--width": `${width + 1}px` } as CSSProperties}>
      <div className="divider" {...dividerProps} />
      <aside ref={ref} aria-label={label} style={{ width }} {...rest}>
        {children}
      </aside>
    </div>
  );
}
