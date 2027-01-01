import { commitDetailsWidths, type Commit } from "@octave/contracts";
import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { ResizeHandle } from "../resize-handle.tsx";
import { CommitDetails } from "./commit-details.tsx";

export interface DetailsSize {
  /** The one that the person chose. */
  detailsWidth: number | null;
  onDetailsWidth: (width: number) => Promise<unknown>;
}

/** What the list keeps, with the divider. The styles keep to the same numbers. */
const besideDetails = 401;
const aboveDetails = 111;
const heights = { min: 100, max: 1200 };

/** Beside the list, or below it in a narrow window. Only the styles decide that, so there is a divider for each. */
export function DetailsPane({ actions, box, detailsWidth, onDetailsWidth, commit, ...rest }: DetailsSize & { /** What can be done with the commit, above its details. */ actions?: ReactNode; box: RefObject<HTMLDivElement | null>; commit: Commit } & ComponentProps<typeof CommitDetails>) {
  const pane = useRef<HTMLElement>(null);
  const id = useId();
  // The commits are on screen before one of them can be selected.
  const [standard] = useState(() => {
    const { clientWidth, clientHeight } = box.current!;
    return { width: Math.round(Math.max(commitDetailsWidths.min, Math.min(370, clientWidth * 0.28))), height: Math.round(Math.max(heights.min, clientHeight * 0.44)) };
  });
  const width = useRef(detailsWidth ?? standard.width);
  const height = useRef(standard.height);
  // The divider changes them from here on, without a render. When a hidden tab comes back, `box` is not set yet, but the element is there.
  useLayoutEffect(() => {
    const { style } = pane.current!.parentElement!;
    style.setProperty("--details-width", `${width.current}px`);
    style.setProperty("--details-height", `${height.current}px`);
  }, []);
  useLayoutEffect(() => {
    pane.current!.scrollTo(0, 0);
  }, [commit.hash]);
  const shared = { className: "divider", label: "Resize commit details", describe: (size: number) => `${size} pixels`, "aria-controls": id, title: "Drag to resize · Double-click to reset", pane: box };
  return (
    <>
      <ResizeHandle {...shared} width={width} property="--details-width" limits={commitDetailsWidths} side="right" room={() => box.current!.clientWidth - besideDetails} reset={standard.width} save={onDetailsWidth} />
      <ResizeHandle {...shared} width={height} property="--details-height" limits={heights} side="below" room={() => box.current!.clientHeight - aboveDetails} reset={standard.height} />
      <aside ref={pane} id={id} aria-label="Commit details">{actions}<CommitDetails commit={commit} {...rest} /></aside>
    </>
  );
}
