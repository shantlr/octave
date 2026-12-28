import { maxTitleLength, type Discussion, type Implementation, type WorkspaceSnapshot } from "@octave/contracts";
import { useState } from "react";
import { Icon, Menu } from "../controls.tsx";
import { pendingOf } from "../ideas/ideas-state.ts";
import { SuggestionsButton } from "../ideas/links.tsx";
import { scopeName } from "../implementation/words.ts";
import type { DiscussionPanes } from "../panes.ts";
import { ReviewButton } from "../review/draft-comments.tsx";

export interface HeaderActions {
  onRename: (title: string) => void;
  onClose: () => void;
  onLinks: () => void;
  onDrop: (implementation: Implementation) => void;
  onQuickFix: () => void;
  onScope: () => void;
  onShowList: () => void;
  onSuggestions: () => void;
  onIdeas: () => void;
  onRecords: () => void;
  onHandoff: () => void;
}

interface HeaderProps {
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  implementation: Implementation | undefined;
  panes: DiscussionPanes;
  isWorking: boolean;
  isListShown: boolean;
  /** The line that says so is in the sidebar, which can be hidden. */
  hasUpdateFailed: boolean;
  coreStopped: boolean;
  problem: string;
  actions: HeaderActions;
}

export function Header({ discussion, workspace, implementation, panes, isWorking, isListShown, hasUpdateFailed, coreStopped, problem, actions }: HeaderProps) {
  const { onRename, onClose, onLinks, onDrop, onQuickFix, onScope, onShowList, onSuggestions, onIdeas, onHandoff } = actions;
  const pending = pendingOf(workspace.ideas, discussion.homeProjectId);
  const [title, setTitle] = useState<string>();
  const projectName = (id: string) => workspace.projects.find((project) => project.id === id)?.name;
  const finish = () => {
    if (title?.trim() && title.trim() !== discussion.title) onRename(title);
    setTitle(undefined);
  };

  return (
    <header>
      <span className="home">{projectName(discussion.homeProjectId)}</span>
      <span aria-hidden>/</span>
      {title === undefined ? (
        <>
          <strong title={discussion.title}>{discussion.title}</strong>
          <Menu label="Discussion menu" className="quiet" icon={<Icon name="down" />}>
            <button disabled={coreStopped} onClick={() => setTitle(discussion.title)}>
              Rename
            </button>
            <button disabled={coreStopped} onClick={onLinks}>
              Show in other projects…
            </button>
            {!implementation && <button disabled={coreStopped} onClick={actions.onRecords}>Decisions &amp; brief history</button>}
            <button disabled={coreStopped || isWorking} title={isWorking ? "Stop the agent first" : undefined} onClick={onClose}>
              Close discussion
            </button>
            {implementation ? (
              <button disabled={coreStopped} title="Changes no file and no branch" onClick={() => onDrop(implementation)}>
                {implementation.isDropped ? "Take this work up again" : "Drop this work"}
              </button>
            ) : (
              <button disabled={coreStopped} onClick={onQuickFix}>
                Quick fix…
              </button>
            )}
          </Menu>
        </>
      ) : (
        <input
          className="rename"
          aria-label="Discussion name"
          autoFocus
          maxLength={maxTitleLength}
          value={title}
          onFocus={({ target }) => target.select()}
          onChange={({ target }) => setTitle(target.value)}
          onBlur={finish}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") finish();
            if (event.key === "Escape") {
              event.preventDefault();
              setTitle(undefined);
            }
          }}
        />
      )}
      <span className="also" role={problem ? "alert" : undefined}>
        {problem || (discussion.linkedProjectIds.length > 0 && `Also in ${discussion.linkedProjectIds.map(projectName).join(", ")}`)}
      </span>
      {/* Only seen while a small window gives the place of the list to the Studio. */}
      <button className="quiet show-discussions" aria-label="Show discussions" aria-description={hasUpdateFailed ? "Update failed" : undefined} data-failed={hasUpdateFailed || undefined} title="Show discussions" aria-expanded={isListShown} onClick={onShowList}>
        <Icon name="list" />
      </button>
      {pending.length > 0 && <SuggestionsButton count={pending.length} onOpen={onSuggestions} />}
      {implementation ? (
        <>
          <div className="workspace-actions" />
          <button className="outline" onClick={onScope}>
            {scopeName(implementation)}
          </button>
        </>
      ) : (
        <button className="outline" onClick={onIdeas}>
          Ideas
        </button>
      )}
      <button className="outline knowledge-button" aria-label="Knowledge" aria-pressed={panes.isOpen(discussion.id, "knowledge")} title="What the agent is told besides your message" onClick={() => panes.toggle(discussion.id, "knowledge")}>
        <Icon name="knowledge" />
        <span>Knowledge</span>
      </button>
      <ReviewButton
        discussion={discussion}
        repositories={workspace.repositories}
        implementation={implementation}
        disabled={coreStopped}
        isOpen={panes.isOpen(discussion.id, "review")}
        onOpen={() => panes.toggle(discussion.id, "review")}
      />
      {!implementation && (
        <button className="primary" disabled={coreStopped} onClick={onHandoff}>
          Handoff
        </button>
      )}
    </header>
  );
}
