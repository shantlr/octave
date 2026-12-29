import type { CommentMark, DesignTarget, Drawing, PageTweaks } from "@octave/contracts";

/** What the Studio and the inspector of a page tell each other. */

/** In the pixels of the page, from the corner of its window. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WatchedComment {
  id: string;
  target: CommentMark;
  /** The page is another one than at the time of the comment, so the element has to look the same as well. */
  isChanged: boolean;
}

export type InspectorRequest =
  | { type: "start" }
  | { type: "stop" }
  | { type: "point"; x: number; y: number }
  | { type: "leave" }
  | { type: "step"; to: "parent" | "child" | "next" | "previous" }
  | { type: "inspectDrawing"; requestId: string; points: Drawing["points"] }
  | { type: "pick"; requestId: string }
  | { type: "scroll"; x: number; y: number; dx: number; dy: number }
  | { type: "watch"; comments: WatchedComment[] }
  | { type: "reveal"; id: string }
  /** Also while nobody comments. Only a page with scripts can be adjusted. */
  | { type: "tweak"; tweaks: PageTweaks };

/** `hidden`: it is there, but not in sight. `lost`: nothing on the page is what the comment was about. */
export type Place = Box | "hidden" | "lost";

export type InspectorReply =
  | { type: "ready" }
  /** `trail` is missing when nothing is selected. */
  | { type: "selected"; trail: string[] | null; box: Box | null }
  | { type: "circled"; requestId: string; parts: DesignTarget[] }
  | { type: "picked"; requestId: string; target: DesignTarget | null }
  | { type: "places"; places: Record<string, Place> }
  /** Someone pressed C while the page had the focus. */
  | { type: "toggle" };
