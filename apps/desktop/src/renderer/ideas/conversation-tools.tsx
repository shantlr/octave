import type { Discussion } from "@octave/contracts";
import type { ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { ariaKeys, label, newIdeaKey } from "../shortcuts.ts";
import { useDraft, useWorkspaceStore } from "../workspace.ts";
import { NoticeLine } from "./idea-notice.tsx";
import { notesAround } from "./ideas-state.ts";
import type { IdeasControl } from "./use-ideas.ts";

interface ConversationToolsProps {
  discussion: Discussion;
  control: IdeasControl;
  coreStopped: boolean;
  /** Opens the quick idea with the draft of this project. */
  onNewIdea: (projectId: string) => void;
  onOpenIdea: (ideaId: string) => void;
  /** Switches for the other panes beside the discussion. */
  children?: ReactNode;
  /** Stands at the right end of the row. */
  end?: ReactNode;
}

/** One quiet line above the composer. It never touches the message. */
export function ConversationTools({ discussion, control, coreStopped, onNewIdea, onOpenIdea, children, end }: ConversationToolsProps) {
  const ideas = useWorkspaceStore(state => state.workspace!.ideas);
  const { linked, saved } = notesAround(ideas, discussion);
  const count = linked.length + saved.length;
  const linkedLabel = count === 1 ? "Linked idea" : `${count} linked ideas`;
  const projectId = discussion.homeProjectId;
  return (
    <div className="idea-tools">
      <SaveIdea projectId={projectId} disabled={coreStopped} onOpen={() => onNewIdea(projectId)} />
      <div role="group" aria-label="Beside the discussion" className="pane-switcher">
        {count > 0 && (
          <button type="button" className="quiet" aria-label={linkedLabel} title={linkedLabel} aria-pressed={control.isPaneOpen(discussion.id)} onClick={() => control.togglePane(discussion.id)}>
            <Icon name="idea" /> <span>{linkedLabel}</span>
          </button>
        )}
        {children}
      </div>
      {control.notice?.discussionId === discussion.id && <NoticeLine notice={control.notice} projectId={projectId} coreStopped={coreStopped} onOpenIdea={onOpenIdea} onRetry={onNewIdea} />}
      {end}
    </div>
  );
}

function SaveIdea({ projectId, disabled, onOpen }: { projectId: string; disabled: boolean; onOpen: () => void }) {
  const hasDraft = useDraft({ type: "idea", projectId }).text.trim() !== "";
  return (
    <button type="button" className="quiet" aria-label="Save idea" aria-description={hasDraft ? "Draft" : undefined} aria-keyshortcuts={ariaKeys(newIdeaKey)} disabled={disabled} onClick={onOpen}>
      <Icon name="plus" /> <span>Save idea</span> <kbd aria-hidden>{label(newIdeaKey)}</kbd>
      {hasDraft && <b>Draft</b>}
    </button>
  );
}
