import { maxPoints, type Drawing } from "@octave/contracts";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Box } from "./inspector-messages.ts";

type Point = [number, number];

export function useCommentGesture(enabled: boolean, viewport: Box, at: (event: PointerEvent) => { x: number; y: number }, pick: () => void, draw: (drawing: Drawing) => void) {
  const drag = useRef<{ id: number; x: number; y: number; points: Point[] } | undefined>(undefined);
  const [ink, setInk] = useState<Point[]>();
  const cancel = () => {
    drag.current = undefined;
    setInk(undefined);
  };
  useEffect(() => {
    if (!enabled) cancel();
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [enabled]);

  const point = (event: PointerEvent): Point => {
    const { x, y } = at(event);
    return [Math.round(viewport.x + x), Math.round(viewport.y + y)];
  };
  const move = (event: PointerEvent) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    if (start.points.length === 1 && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) return;
    // Keep the entire stroke, including the end, even on high-frequency devices.
    if (start.points.length >= maxPoints) start.points = start.points.filter((_, i) => i % 2 === 0);
    start.points.push(point(event));
    setInk([...start.points]);
  };
  return {
    drag, ink, cancel, move,
    down(event: PointerEvent) {
      if (!enabled || event.button || drag.current || !event.isPrimary) return;
      const { x, y } = at(event);
      if (x < 0 || y < 0 || x > viewport.width || y > viewport.height) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, points: [point(event)] };
    },
    up(event: PointerEvent) {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      move(event);
      cancel();
      if (start.points.length === 1) pick();
      else draw({ width: viewport.width, height: viewport.height, points: start.points });
    },
  };
}
