import { targetTrail, targetName, type DesignComment, type DesignRevision } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import type { ReplyLine } from "./map/review-items.ts";
import type { StudioControl } from "./use-studio.ts";
import { Button } from "../ui/button.tsx";

/** Stand in one row with the comments on replies. */
export function DesignCommentChips({ comments, revisions, control, disabled }: { comments: DesignComment[]; revisions: DesignRevision[]; control: StudioControl; disabled: boolean }) {
  return comments.map((comment) => {
    const place = `${comment.label} · ${targetName(comment.target)}`;
    const isGone = !revisions.some(({ id }) => id === comment.revisionId);
    return (
      <li key={comment.id} className="design-chip">
        <button
          type="button"
          aria-label={`Open comment on ${place}: ${comment.text}`}
          title={isGone ? "This mockup is no longer in the Studio." : `${comment.title}\n${targetTrail(comment.target)}`}
          disabled={disabled || isGone}
          onClick={() => void control.comments.reveal(comment)}
        >
          <Icon name="comment" small />
          <span>
            <b>{place}</b> {comment.text}
          </span>
        </button>
        <Button type="button" aria-label={`Remove comment on ${place}: ${comment.text}`} title="Remove comment" disabled={disabled} onClick={() => control.comments.remove(comment)}>
          <Icon name="close" small />
        </Button>
      </li>
    );
  });
}

/** Answers and choices of a review, until they are sent. */
export function StudioLineChips({ lines, discussionId, control, disabled }: { lines: ReplyLine[]; discussionId: string; control: StudioControl; disabled: boolean }) {
  return lines.map(({ key, screenId, label }) => (
    <li key={key} className="design-chip">
      <button type="button" aria-label={`Show ${label}`} title={label} disabled={disabled} onClick={() => control.reveal(discussionId, screenId)}>
        <Icon name="check" small />
        <span>{label}</span>
      </button>
      <button type="button" aria-label={`Remove ${label}`} title="Take it back" disabled={disabled} onClick={() => control.dropLine(discussionId, key)}>
        <Icon name="close" small />
      </button>
    </li>
  ));
}
