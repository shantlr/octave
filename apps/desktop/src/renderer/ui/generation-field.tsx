import { type ReactNode } from "react";
import { BorderLight } from "./border-light.tsx";
import "./generation-field.css";
import { Ribbons } from "./opal.tsx";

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
  return (
    <div className="generation-field">
      {children}
      <div className="generation" data-active={isGenerating} aria-hidden>
        <Ribbons />
        {hasBorderLight && <BorderLight />}
      </div>
      <span className="generation-label" role="status">{isGenerating && label}</span>
    </div>
  );
}
