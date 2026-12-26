import { useState } from "react";

/** What can stand beside a discussion. One at a time, so the conversation keeps its room. */
export type PaneName = "ideas" | "studio" | "review" | "knowledge" | "file";

/** Every discussion remembers its own until the window reloads. */
export function useDiscussionPanes() {
  const [open, setOpen] = useState<Readonly<Record<string, PaneName | undefined>>>({});
  return {
    isOpen: (discussionId: string, pane: PaneName) => open[discussionId] === pane,
    show: (discussionId: string, pane: PaneName) => setOpen((current) => ({ ...current, [discussionId]: pane })),
    toggle: (discussionId: string, pane: PaneName) => setOpen((current) => ({ ...current, [discussionId]: current[discussionId] === pane ? undefined : pane })),
  };
}

export type DiscussionPanes = ReturnType<typeof useDiscussionPanes>;
