import { useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { PlainMarkdown } from "../markdown.tsx";
import "./clamped-markdown.css";

interface Props {
  label: string;
  text: string;
  /** What stands there until all of it is asked for, when that is not simply its beginning. */
  preview?: string;
  className: string;
}

/** The first three lines of a text, and all of it in the same place on request. */
export function ClampedMarkdown({ label, text, preview = text, className }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [isCut, setIsCut] = useState(false);
  const part = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (isOpen) return;
    const element = part.current!;
    const measure = () => setIsCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isOpen, preview]);

  return (
    <section className={className} aria-label={label}>
      <div className="clamped-label">
        <span>{label}</span>
        {(isOpen || isCut || preview !== text) && (
          <button type="button" aria-expanded={isOpen} aria-controls={id} onClick={() => setIsOpen(!isOpen)}>
            {isOpen ? "Show less" : "Show all"} <Icon name="down" small />
          </button>
        )}
      </div>
      <div
        ref={part}
        id={id}
        className="clamped-text"
        data-clamped={!isOpen || undefined}
        // The keyboard can reach a link below the third line, which would scroll the lines above it away.
        onFocus={({ target }) => {
          if (!isOpen && target.getBoundingClientRect().bottom > part.current!.getBoundingClientRect().bottom + 1) setIsOpen(true);
        }}
      >
        <PlainMarkdown className="experiment-text" text={isOpen ? text : preview} />
      </div>
    </section>
  );
}
