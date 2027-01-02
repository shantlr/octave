import { useLayoutEffect, useRef, type ReactNode } from "react";
import { formatShortTokens, formatShortUsd } from "../usage-text.ts";

const prefersStill = matchMedia("(prefers-reduced-motion: reduce)");
export const duration = 180;

/** Calls `step` with 0 to 1, and with 1 at once where motion is not wanted. Returns what stops it. */
export function play(length: number, step: (progress: number) => void, onEnd?: () => void) {
  let frame = 0;
  const start = performance.now();
  const tick = (now: number) => {
    const progress = prefersStill.matches ? 1 : Math.min(1, Math.max(0, (now - start) / length));
    step(progress);
    if (progress < 1) frame = requestAnimationFrame(tick);
    else onEnd?.();
  };
  tick(start);
  return () => cancelAnimationFrame(frame);
}

export const easeOut = (progress: number) => 1 - (1 - progress) ** 3;

/** Draws a number on its way to each new value. A newer value takes over from wherever it is. Nothing leads to or from an unknown one. */
function useTween(target: number | null, draw: (value: number | null) => void) {
  const shown = useRef(target);
  const latest = useRef(draw);
  useLayoutEffect(() => {
    latest.current = draw;
    draw(shown.current);
  });
  useLayoutEffect(() => {
    const from = shown.current;
    const show = (value: number | null) => {
      shown.current = value;
      latest.current(value);
    };
    if (from === target) return;
    if (from === null || target === null) return show(target);
    return play(duration, (progress) => show(progress === 1 ? target : from + (target - from) * easeOut(progress)));
  }, [target]);
}

interface FigureProps {
  value: number | null;
  /** Takes its place while there is no value. */
  otherwise?: string;
}

/** A number that moves to its next value. */
export function Figure({ value, format, otherwise = "—" }: FigureProps & { format: (value: number) => string }) {
  const node = useRef<HTMLSpanElement>(null);
  useTween(value, (current) => { node.current!.textContent = current === null ? otherwise : format(current); });
  return <span ref={node} />;
}

export const TokenFigure = (props: FigureProps) => <Figure {...props} format={formatShortTokens} />;
export const CostFigure = (props: FigureProps) => <Figure {...props} format={formatShortUsd} />;

/** A percentage and its bar. One value draws both, so they never disagree. */
export function Share({ label, percent, color, children }: { label: string; percent: number | null; color: string; children: ReactNode }) {
  const text = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useTween(percent, (current) => {
    text.current!.textContent = current === null ? "—" : `${Math.round(current)}%`;
    bar.current!.style.width = `${current ?? 0}%`;
  });
  return (
    <article aria-label={label}>
      <strong>{label} · <span ref={text} /></strong>
      {children}
      <div className="rail"><div ref={bar} style={{ background: color }} /></div>
    </article>
  );
}
