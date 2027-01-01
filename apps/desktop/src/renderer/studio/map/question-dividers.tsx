import { questionPaneSizes, type QuestionPaneSide } from "@octave/contracts";
import { useRef, type RefObject } from "react";
import { ResizeHandle } from "../../resize-handle.tsx";

/** What the map keeps on each side. The styles keep to the same numbers. */
const besidePane = 320;
const widths = questionPaneSizes.width;

interface QuestionDividersProps {
  /** The map and the pane together. */
  area: RefObject<HTMLDivElement | null>;
  saved: Partial<Record<QuestionPaneSide, number>>;
  onSize: (side: QuestionPaneSide, size: number) => Promise<unknown>;
}

export function QuestionDividers({ area, saved, onSize }: QuestionDividersProps) {
  const width = useRef(saved.width ?? 326);
  const shared = { className: "divider", label: "Resize question pane", describe: (size: number) => `${size} pixels`, pane: area };
  return (
    <ResizeHandle {...shared} width={width} property="--question-width" limits={widths} side="right" room={() => area.current!.clientWidth - besidePane} reset={326} save={(size) => onSize("width", size)} />
  );
}
