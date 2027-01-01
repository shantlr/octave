import { useEffect, useRef, type ReactNode } from "react";
import { BorderLight } from "./border-light.tsx";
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

/** Shows over a field that its content is being generated. Covers what it had, and keeps its size. */
export function GenerationField({ isGenerating, label, hasBorderLight = false, children }: GenerationFieldProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => animateCurrent(canvas.current!), []);
  return (
    <div className="generation-field">
      {children}
      <div className="generation" data-active={isGenerating} aria-hidden>
        <canvas ref={canvas} />
        {hasBorderLight && <BorderLight />}
      </div>
      <span className="generation-label" role="status">{isGenerating && label}</span>
    </div>
  );
}
