import { compareCodeComments, describeLines, type CodeComment, type Discussion, type Implementation, type ProjectRepository } from "@octave/contracts";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "../controls.tsx";
import { PaneButton } from "../conversation/pane-button.tsx";
import { paneKeys } from "../shortcuts.ts";
import { commentStates } from "./review-text.ts";
import { useCommentStates } from "./use-review.ts";

/** Files change while nobody looks at them here, so the marks are renewed now and then. */
const pause = 5000;

/** Only where there is something to review, so a project without a repository looks as it always did. */
export function ReviewButton({ discussion, repositories, implementation, disabled, onOpen, isOpen }: { discussion: Discussion; repositories: ProjectRepository[]; implementation: Implementation | undefined; disabled: boolean; onOpen: () => void; isOpen: boolean }) {
  const projectIds = [discussion.homeProjectId, ...discussion.linkedProjectIds];
  // An implementation has only its own checkout, whatever the project names by now.
  if (implementation ? implementation.branch === null : !repositories.some(({ projectId }) => projectIds.includes(projectId))) return null;
  if (implementation) return <PaneButton name="Review" shortcut={paneKeys.review} isOpen={isOpen} disabled={disabled} onToggle={onOpen} />;
  return (
    <button className="outline header-action review-button" aria-label="Review code" disabled={disabled} aria-expanded={isOpen} onClick={onOpen}>
      <Icon name="code" />
      <span>Review code</span>
    </button>
  );
}

/** The comments on code in the draft of a discussion, in the order in which they are sent. */
export function useDraftCodeComments(discussionId: string, all: CodeComment[]) {
  return useMemo(() => all.filter((comment) => comment.discussionId === discussionId).sort(compareCodeComments), [all, discussionId]);
}

/** Stand in one row with the comments on replies. */
export function CodeCommentChips({ discussionId, comments, disabled, onOpen }: { discussionId: string; comments: CodeComment[]; disabled: boolean; onOpen: (id: string) => void }) {
  const [look, setLook] = useState(0);
  const states = useCommentStates(discussionId, comments, look);
  useEffect(() => {
    if (comments.length === 0) return;
    const next = () => !document.hidden && setLook((last) => last + 1);
    const timer = setInterval(next, pause);
    window.addEventListener("focus", next);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", next);
    };
  }, [comments.length > 0]);

  return comments.map((comment) => {
    const state = states[comment.id] ?? "current";
    const place = `${comment.path.slice(comment.path.lastIndexOf("/") + 1)}, ${describeLines(comment)}`;
    return (
      <li key={comment.id} className="code-chip">
        <button
          type="button"
          aria-label={`Open comment on ${place}: ${comment.text}`}
          title={[`${comment.path}, ${describeLines(comment)}`, ...(state === "current" ? [] : [commentStates[state]]), comment.excerpt.slice(0, 300)].join("\n")}
          disabled={disabled}
          onClick={() => onOpen(comment.id)}
        >
          <Icon name="comment" />
          {state !== "current" && <b className="changed">Outdated</b>}
          <span>
            {place}: {comment.text}
          </span>
        </button>
        <button type="button" aria-label={`Remove comment on ${place}: ${comment.text}`} title="Remove comment" disabled={disabled} onClick={() => void window.octave.review.removeComment(discussionId, comment.id).catch(() => {})}>
          <Icon name="close" />
        </button>
      </li>
    );
  });
}
