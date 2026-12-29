import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import "./generation-field.css";
import { animateCurrent } from "./opal-current.ts";

interface GenerationFieldProps {
  isGenerating: boolean;
  /** Read out while it generates. */
  label: string;
  /** A light that moves around the border. */
  hasBorderLight?: boolean;
  /** One field of any height, which fills the width. */
  children: ReactNode;
}

/** Strokes on top of each other, from the short center to the faint ends. Lengths are in thousandths of the way around. */
const strokes = Array.from({ length: 36 }, (_, index) => ({ length: 4 + 5 * index, opacity: 0.09 - 0.002 * index }));

/** Shows over a field that its content is being generated. Covers what it had, and keeps its size. */
export function GenerationField({ isGenerating, label, hasBorderLight = false, children }: GenerationFieldProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => animateCurrent(canvas.current!), []);
  return (
    <div className="generation-field">
      {children}
      <div className="generation" data-active={isGenerating} aria-hidden>
        <canvas ref={canvas} />
        {hasBorderLight && (
          <svg>
            {strokes.map(({ length, opacity }) => (
              <rect key={length} pathLength={1000} strokeDasharray={`${length} ${1000 - length}`} strokeOpacity={opacity} style={{ "--half": `${length / 2}px` } as CSSProperties} />
            ))}
          </svg>
        )}
      </div>
      <span className="generation-label" role="status">{isGenerating && label}</span>
    </div>
  );
}
