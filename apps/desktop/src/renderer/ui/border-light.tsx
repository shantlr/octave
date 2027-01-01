import type { CSSProperties } from "react";
import "./border-light.css";

/** Strokes on top of each other, from the short center to the faint ends. Lengths are in thousandths of the way around. */
const strokes = Array.from({ length: 36 }, (_, index) => ({ length: 4 + 5 * index, opacity: 0.09 - 0.002 * index }));

/** A light that moves around the border of a button or a field while something is waited for. */
export const BorderLight = () => (
  <svg className="border-light" aria-hidden>
    {strokes.map(({ length, opacity }) => (
      <rect key={length} pathLength={1000} strokeDasharray={`${length} ${1000 - length}`} strokeOpacity={opacity} style={{ "--half": `${length / 2}px` } as CSSProperties} />
    ))}
  </svg>
);
