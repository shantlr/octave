import { questionPaneSizes, type QuestionPaneSide } from "@octave/contracts";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ResizeHandle } from "../../resize-handle.tsx";

/** What the map keeps on each side. The styles keep to the same numbers. */
const besidePane = 320;
const abovePane = 170;
const { width: widths, height: heights } = questionPaneSizes;

interface QuestionDividersProps {
  /** The map and the pane together. */
  area: RefObject<HTMLDivElement | null>;
  saved: Partial<Record<QuestionPaneSide, number>>;
  onSize: (side: QuestionPaneSide, size: number) => Promise<unknown>;
}

/** The pane stands beside the map, or beneath it in a narrow Studio. Only the styles decide that, so there is a divider for each. */
export function QuestionDividers({ area, saved, onSize }: QuestionDividersProps) {
  // Until someone chooses a height, the pane has half of what there is.
  const [half, setHalf] = useState(() => Math.max(heights.min, Math.round(area.current!.clientHeight / 2)));
  const width = useRef(saved.width ?? widths.initial);
  const height = useRef(saved.height ?? half);
  const hasHeight = saved.height !== undefined;
  useEffect(() => {
    const element = area.current!;
    const observer = new ResizeObserver(() => {
      const next = Math.max(heights.min, Math.round(element.clientHeight / 2));
      if (!hasHeight) height.current = next;
      setHalf(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [area, hasHeight]);
  const shared = { className: "divider", label: "Resize question pane", describe: (size: number) => `${size} pixels`, pane: area };
  return (
    <>
      <ResizeHandle {...shared} width={width} property="--question-width" limits={widths} side="right" room={() => area.current!.clientWidth - besidePane} reset={widths.initial} save={(size) => onSize("width", size)} />
      <ResizeHandle {...shared} width={height} property="--question-height" limits={heights} side="below" room={() => area.current!.clientHeight - abovePane} reset={half} save={(size) => onSize("height", size)} />
    </>
  );
}
