import { useState, type KeyboardEvent, type PointerEvent } from "react";

interface ResizableWidthOptions {
  label: string;
  initial: number;
  limits: { min: number; max: number };
  /** Where the pane is in the window. The divider is on its other side. */
  side: "left" | "right";
  save: (width: number) => Promise<unknown>;
  /** What the window has for it now. Without it, only the limits count. */
  leftOffset?: () => number;
  room?: () => number;
}

/** The width of a pane, and what its divider needs for the pointer and the keyboard. */
export function useResizableWidth({ label, initial, limits, side, save, room, leftOffset }: ResizableWidthOptions) {
  const [width, setWidth] = useState(initial);
  const clamp = (next: number) => Math.max(limits.min, Math.min(limits.max, room?.() ?? limits.max, Math.round(next)));
  // Not localStorage: it belongs to the page's address, which changes with each development server.
  /** The divider itself is one pixel wide. */
  const widthAt = (x: number) => clamp(side === "left" ? x - (leftOffset?.() ?? 0) : window.innerWidth - x - 1);
  const keep = (next: number) => void save(next).catch(() => {});

  const dividerProps = {
    role: "separator",
    "aria-orientation": "vertical" as const,
    "aria-label": label,
    "aria-valuenow": width,
    "aria-valuemin": limits.min,
    "aria-valuemax": limits.max,
    tabIndex: 0,
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) setWidth(widthAt(event.clientX));
    },
    onLostPointerCapture: () => keep(width),
    onKeyDown: (event: KeyboardEvent) => {
      const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      // In a small window, the pane is narrower than the width it would like to have.
      const next = clamp(clamp(width) + (side === "left" ? step : -step));
      setWidth(next);
      keep(next);
    },
  };
  return { width, dividerProps };
}
