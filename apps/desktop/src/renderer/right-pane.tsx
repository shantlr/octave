import { createContext, useContext, useEffectEvent, useLayoutEffect, useRef, type ComponentProps, type CSSProperties, type RefObject } from "react";
import { usePaneDismissal } from "./pane-dismissal.ts";
import { ResizeHandle } from "./resize-handle.tsx";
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
  openedAt: number;
  onGone: () => void;
}

/** Whether a pane and the conversation fit beside each other. The styles decide the same with a container query. */
export const hasRoomBeside = () => (document.querySelector(".stage")?.clientWidth ?? 0) >= 800;

/** Comes from what keeps the open pane, so that no pane has to pass it on. */
export const PaneMotion = createContext<PaneMotion>({ isStill: false, isLeaving: false, openedAt: 0, onGone: () => {} });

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
 * Escape and the focus work as `usePaneDismissal` says.
 */
export function RightPane({ ref, label, resizeLabel, initialWidth, limits, onWidth, onClose, children, ...rest }: RightPaneProps) {
  const { isStill, isLeaving, openedAt, onGone } = useContext(PaneMotion);
  const frame = useRef<HTMLDivElement>(null);
  const giveBackFocus = usePaneDismissal(frame, { openedAt, isLeaving, onClose });
  const width = useRef(initialWidth);
  const room = () => {
    const all = frame.current!.parentElement!.clientWidth;
    return isOver(frame.current!) ? Math.max(smallest, all - inSight) : all - conversationWidth - 1;
  };

  const reportGone = useEffectEvent(onGone);
  const leave = useEffectEvent(giveBackFocus);
  useLayoutEffect(() => {
    if (!isLeaving) return;
    leave();
    let isCurrent = true;
    // Without motion there is nothing to wait for.
    void Promise.allSettled(frame.current!.getAnimations().map(({ finished }) => finished)).then(() => isCurrent && reportGone());
    return () => {
      isCurrent = false;
    };
  }, [isLeaving]);

  return (
    <div ref={frame} className="right-pane" data-still={isStill || undefined} data-leaving={isLeaving || undefined} inert={isLeaving} style={{ "--width": `${width.current}px` } as CSSProperties}>
      <ResizeHandle className="divider" label={resizeLabel} width={width} pane={frame} property="--width" limits={limits} side="right" room={room} save={onWidth} />
      {/* A click on plain text in it gives it the keyboard, and so Escape. */}
      <aside ref={ref} tabIndex={-1} aria-label={label} {...rest}>
        {children}
      </aside>
    </div>
  );
}
