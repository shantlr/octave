import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { ResizeHandle } from "../resize-handle.tsx";
import "./file-tree.css";

interface TreePanelProps {
  isOpen: boolean;
  /** Belongs to the owner of the pane, because the panel can go away while there is nothing to list. */
  width: RefObject<number>;
  limits: { min: number; max: number };
  /** Lies over the content. The styles decide the same with `--tree-over`. */
  isOver: boolean;
  onWidth: (width: number) => Promise<unknown>;
  children: ReactNode;
}

/**
 * The side of a `.tree-split`, which slides away and has a width of its own.
 * Always there, so it can slide in and out, and it keeps its place and its folders.
 */
export function TreePanel({ isOpen, width, limits, isOver, onWidth, children }: TreePanelProps) {
  const slot = useRef<HTMLDivElement>(null);
  return (
    <div ref={slot} className="tree-slot" data-open={isOpen} style={{ "--tree-width": `${width.current}px` } as CSSProperties}>
      <div className="tree-pane">{children}</div>
      <ResizeHandle
        className="divider"
        label="Resize files"
        width={width}
        pane={slot}
        property="--tree-width"
        limits={limits}
        side="left"
        room={() => Math.floor(slot.current!.parentElement!.clientWidth * (isOver ? 0.85 : 0.6))}
        save={onWidth}
      />
    </div>
  );
}

/** Whether an element is at most this wide. Undefined until it was measured. */
export function useIsNarrow(element: RefObject<HTMLElement | null>, limit: number) {
  const [isNarrow, setIsNarrow] = useState<boolean>();
  useLayoutEffect(() => {
    const measure = () => setIsNarrow(element.current!.clientWidth <= limit);
    const observer = new ResizeObserver(measure);
    observer.observe(element.current!);
    measure();
    return () => observer.disconnect();
  }, [element, limit]);
  return isNarrow;
}
