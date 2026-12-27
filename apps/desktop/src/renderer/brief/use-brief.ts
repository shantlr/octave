import type { PassageComment } from "@octave/contracts";
import { useCallback, useMemo, useRef, useState } from "react";
import type { DiscussionPanes } from "../panes.ts";

interface BriefView {
  /** The change that is marked in the text. Without it, only the text is shown. */
  updateId?: string | undefined;
  /** Kept here, so the words outlive the pane and the discussion on screen. */
  edit?: { text: string; agentVersion: number; problem: string } | undefined;
  /** A comment to show as soon as the text is there. */
  wanted?: PassageComment | undefined;
}

const nothing: BriefView = {};

/** The brief beside its discussion, by discussion, until the window reloads. */
export function useBrief(panes: DiscussionPanes) {
  const [views, setViews] = useState<Readonly<Record<string, BriefView>>>({});
  /** Why the message has to wait for a note on the brief. */
  const [noteProblem, setNoteProblem] = useState("");
  /** The composer, for the pane beside it. */
  const message = useRef<HTMLTextAreaElement>(null);
  const change = useCallback((discussionId: string, next: BriefView) => setViews((current) => ({ ...current, [discussionId]: { ...current[discussionId], ...next } })), []);
  return useMemo(() => ({
    message,
    noteProblem,
    setNoteProblem,
    change,
    view: (discussionId: string) => views[discussionId] ?? nothing,
    isOpen: (discussionId: string) => panes.isOpen(discussionId, "brief"),
    toggle: (discussionId: string) => panes.toggle(discussionId, "brief"),
    close: panes.close,
    /** With the marks of one change, or without any. */
    open(discussionId: string, updateId?: string) {
      change(discussionId, { updateId });
      panes.show(discussionId, { type: "brief" });
    },
    reveal(comment: PassageComment) {
      change(comment.discussionId, { wanted: comment, updateId: undefined });
      panes.show(comment.discussionId, { type: "brief" });
    },
  }), [change, noteProblem, panes, views]);
}

export type BriefControl = ReturnType<typeof useBrief>;
