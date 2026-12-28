import { targetName, type DesignComment, type DesignRevision } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import type { Selected, StudioControl } from "./use-studio.ts";

/** Goes along with the message without being asked for, so it has to be in sight. */
export function SelectedDesignChip({ selected: { revision: { discussionId }, design: { label, title }, isKept }, control }: { selected: Selected; control: StudioControl }) {
  const effect = isKept ? "Goes along with your next message." : "Goes along with your messages while the Studio is open.";
  return (
    <div className="selected-design" role="group" aria-label={`Selected mockup ${label}`} title={`${label} · ${title}\n${effect}`}>
      <Icon name="studio" />
      <span>
        <b>{label}</b> {title}
      </span>
      {isKept && (
        <button type="button" aria-label={`Leave out ${label}`} title="Leave it out" onClick={() => control.dropKept(discussionId)}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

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
          title={isGone ? "This mockup is no longer in the Studio. The comment is still sent." : `${comment.title}\n${comment.target.trail.join(" › ")}`}
          disabled={disabled || isGone}
          onClick={() => void control.comments.reveal(comment)}
        >
          <Icon name="comment" />
          <span>
            <b>{place}</b> {comment.text}
          </span>
        </button>
        <button type="button" aria-label={`Remove comment on ${place}: ${comment.text}`} title="Remove comment" disabled={disabled} onClick={() => void control.comments.remove(comment)}>
          <Icon name="close" />
        </button>
      </li>
    );
  });
}
