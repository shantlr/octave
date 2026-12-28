import type { SkillId } from "@octave/agent-acp/instructions";
import { useState } from "react";

type TogglePane = "ideas" | "studio" | "review" | "knowledge" | "brief";
export type ImageTarget = { entryId: string | undefined };
/** What one chip beneath a reply stands for. */
export interface ReplySource {
  runId: string;
  name: SkillId | "knowledge";
}
type Pane = { type: TogglePane } | { type: "file"; target: string; image?: ImageTarget | undefined } | { type: "source"; source: ReplySource; /** It slides out, and counts as closed. */ isLeaving?: true };

/** One pane per discussion, remembered until the window reloads. */
export function useDiscussionPanes() {
  const [open, setOpen] = useState<Readonly<Record<string, Pane | undefined>>>({});
  const [briefWidth, setBriefWidth] = useState<number>();
  const [reviewWidth, setReviewWidth] = useState<number>();
  const [sourceWidth, setSourceWidth] = useState<number>();
  // Only the latest jump is pending, even when the discussion changes.
  const [jump, setJump] = useState<{ discussionId: string; id: string }>();
  const show = (discussionId: string, pane: Pane) => setOpen((current) => ({ ...current, [discussionId]: pane }));
  return {
    active: (discussionId: string) => open[discussionId],
    isOpen: (discussionId: string, type: TogglePane) => open[discussionId]?.type === type,
    show,
    toggle(discussionId: string, type: TogglePane) {
      if (type === "review") setJump(undefined);
      setOpen((current) => ({ ...current, [discussionId]: current[discussionId]?.type === type ? undefined : { type } }));
    },
    close: (discussionId: string) => setOpen((current) => ({ ...current, [discussionId]: undefined })),
    showComment(discussionId: string, id: string) {
      setJump({ discussionId, id });
      show(discussionId, { type: "review" });
    },
    sourceOf(discussionId: string) {
      const pane = open[discussionId];
      return pane?.type === "source" && !pane.isLeaving ? pane.source : undefined;
    },
    /** Does nothing when something else took its place. */
    closeSource: (discussionId: string) => setOpen((current) => (current[discussionId]?.type === "source" ? { ...current, [discussionId]: { ...current[discussionId], isLeaving: true } } : current)),
    briefWidth,
    setBriefWidth,
    reviewWidth,
    setReviewWidth,
    sourceWidth,
    setSourceWidth,
    jump,
    clearJump: () => setJump(undefined),
  };
}

export type DiscussionPanes = ReturnType<typeof useDiscussionPanes>;
