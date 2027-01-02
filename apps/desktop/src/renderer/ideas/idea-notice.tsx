import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../workspace.ts";
import type { IdeaNotice, IdeasControl } from "./use-ideas.ts";
import { Button } from "../ui/button.tsx";

interface NoticeProps {
  notice: IdeaNotice;
  /** The project on screen. The idea can be in another one. */
  projectId: string | undefined;
  coreStopped: boolean;
  onOpenIdea: (ideaId: string) => void;
  /** Opens the draft that could not be saved. */
  onRetry: (projectId: string) => void;
}

/** Says what became of an idea. Gone once the idea is removed. */
export function NoticeLine({ notice, projectId, coreStopped, onOpenIdea, onRetry }: NoticeProps) {
  const isKept = useWorkspaceStore((state) => state.workspace?.ideas.notes.some(({ id, isRemoved }) => id === notice.ideaId && !isRemoved));
  const name = useWorkspaceStore((state) => state.workspace?.projects.find(({ id }) => id === notice.projectId)?.name);
  if (notice.hasFailed) {
    return (
      <span role="alert">
        Your idea is not saved.
        <button type="button" className="quiet" disabled={coreStopped} onClick={() => onRetry(notice.projectId)}>
          Try again
        </button>
      </span>
    );
  }
  if (!isKept) return null;
  return (
    <span role="status">
      {notice.projectId === projectId ? "Saved to Ideas." : `Saved to Ideas in ${name}.`}
      <button type="button" className="quiet" onClick={() => onOpenIdea(notice.ideaId)}>
        Open
      </button>
      <Button type="button" className="quiet" disabled={coreStopped} onClick={() => window.octave.ideas.remove(notice.ideaId, false).catch(() => {})}>
        Undo
      </Button>
    </span>
  );
}

const shownFor = 6000;

/** The same line at the bottom of the window, for pages without a composer. It waits while someone is about to use it. */
export function PassingNotice({ control, isHidden, ...props }: Omit<NoticeProps, "notice"> & { control: IdeasControl; isHidden: boolean }) {
  const { notice, clearNotice } = control;
  const [isHeld, setIsHeld] = useState(false);
  const isShown = notice?.discussionId === null;
  useEffect(() => {
    if (!isShown || isHeld) return;
    const timer = setTimeout(clearNotice, shownFor);
    return () => clearTimeout(timer);
  }, [notice, isShown, isHeld]);
  // A line that goes away under the pointer reports no leave.
  useEffect(() => setIsHeld(false), [notice]);
  if (!isShown || isHidden) return null;
  return (
    <div className="idea-notice" onPointerEnter={() => setIsHeld(true)} onPointerLeave={() => setIsHeld(false)} onFocus={() => setIsHeld(true)} onBlur={() => setIsHeld(false)}>
      <NoticeLine {...props} notice={notice} />
    </div>
  );
}
