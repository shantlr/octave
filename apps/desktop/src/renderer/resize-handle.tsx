import { useEffect, useEffectEvent, useRef, useState, type ComponentProps, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

/** From the press to the release. The styles ask the same with `.divider:active`. */
export const isDividerHeld = () => document.querySelector(".divider:active") !== null;

interface ResizeHandleProps extends Pick<ComponentProps<"div">, "className" | "title" | "aria-controls"> {
  label: string;
  /** The width in words. Without it, only the number is read out. */
  describe?: (width: number) => string;
  /** Belongs to the owner of the pane, so it outlives this handle. The pane renders with it, and a move does not render the pane again. */
  width: RefObject<number | null>;
  /** Gets the width as `property` while the handle moves. */
  pane: RefObject<HTMLElement | null>;
  property?: "width" | `--${string}`;
  limits: { min: number; max: number };
  /** Where the pane is. The handle is on its other side, and for a pane below, the width is a height. */
  side: "left" | "right" | "below";
  /** How far an arrow key goes. */
  step?: number;
  /** What the window has for it now. Without it, only the limits count. */
  room?: () => number;
  /** Home and End go to the limits, and Enter or a double-click to this width. */
  reset?: number;
  /**
   * For a pane whose styles fit it to the window, and give it a width while `width` is null. What is on screen counts then,
   * so a width that does not fit right now stays chosen. Enter or a double-click goes back to the styles. Needs `room`.
   */
  clear?: () => Promise<unknown>;
  /** After each drag and each key. */
  save?: (width: number) => Promise<unknown>;
}

/**
 * The only way to resize a pane. During a drag, nothing renders but this handle:
 * a sidebar or a file tree has hundreds of components, and none of them depends on the width.
 */
export function ResizeHandle({ label, describe, width, pane, property = "width", limits, side, step = 16, room, reset, clear, save, ...rest }: ResizeHandleProps) {
  const [shown, setShown] = useState(width.current ?? limits.min);
  const [most, setMost] = useState(limits.max);
  const drag = useRef<{ pointer: number; from: number; to: number; width: number }>(undefined);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const direction = side === "left" ? 1 : -1;
  const isBelow = side === "below";
  const along = ({ clientX, clientY }: PointerEvent) => (isBelow ? clientY : clientX);
  const clamp = (next: number) => Math.max(limits.min, Math.min(limits.max, room?.() ?? limits.max, Math.round(next)));

  const onScreen = () => Math.round(pane.current!.getBoundingClientRect().width);
  const current = () => clamp(clear ? onScreen() : width.current!);
  const look = useEffectEvent(() => {
    setShown(onScreen());
    setMost(clamp(limits.max));
  });
  const isFitted = clear !== undefined;
  // Not a layout effect: the handle can be inside of the pane, whose ref comes after those.
  useEffect(() => {
    if (!isFitted) return;
    const observer = new ResizeObserver(() => look());
    observer.observe(pane.current!);
    // The room can change while the pane keeps its width.
    observer.observe(pane.current!.parentElement!);
    return () => observer.disconnect();
  }, [isFitted, pane]);

  function resize(next: number) {
    // At the edge of the room nothing moves, so a wider choice stays as it is.
    if (clear && clamp(next) === onScreen()) return;
    width.current = clamp(next);
    pane.current!.style.setProperty(property, `${width.current}px`);
    setShown(width.current);
  }
  /** At most once a frame. `room` reads the layout, so a second width in the same frame would lay out everything twice. */
  function follow() {
    frame.current = 0;
    if (drag.current) resize(drag.current.width + direction * (drag.current.to - drag.current.from));
  }
  // Not localStorage: it belongs to the page's address, which changes with each development server.
  const keep = () => {
    if (width.current !== null) void save?.(width.current).catch(() => {});
  };
  function goBack() {
    if (clear) {
      width.current = null;
      pane.current!.style.removeProperty(property);
      void clear().catch(() => {});
    } else if (reset !== undefined) {
      resize(reset);
      keep();
    }
  }

  return (
    <div
      {...rest}
      role="separator"
      aria-orientation={isBelow ? "horizontal" : "vertical"}
      aria-label={label}
      aria-valuenow={shown}
      aria-valuemin={limits.min}
      aria-valuemax={most}
      aria-valuetext={describe?.(shown)}
      tabIndex={0}
      onPointerDown={(event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        // A line comes to the pointer that took it from beside it. A wide handle stays where it was taken.
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        const [start, end] = isBelow ? [top, bottom] : [left, right];
        const from = Math.max(start, Math.min(end - 1, along(event)));
        // In a small window, the pane is narrower than the width it would like to have.
        drag.current = { pointer: event.pointerId, from, to: along(event), width: current() };
      }}
      onPointerMove={(event: PointerEvent<HTMLElement>) => {
        if (drag.current?.pointer !== event.pointerId) return;
        drag.current.to = along(event);
        frame.current ||= requestAnimationFrame(follow);
      }}
      onLostPointerCapture={() => {
        // A quick release comes before the frame that would have shown the last move.
        if (frame.current) {
          cancelAnimationFrame(frame.current);
          follow();
        }
        drag.current = undefined;
        keep();
      }}
      onDoubleClick={goBack}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === "Enter" && (clear || reset !== undefined)) {
          event.preventDefault();
          goBack();
          return;
        }
        const from = current();
        const next = {
          [isBelow ? "ArrowUp" : "ArrowLeft"]: from - direction * step,
          [isBelow ? "ArrowDown" : "ArrowRight"]: from + direction * step,
          ...((clear || reset !== undefined) && { Home: limits.min, End: limits.max }),
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        resize(next);
        keep();
      }}
    />
  );
}
