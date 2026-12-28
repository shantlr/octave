import type { WorkspaceState } from "../workspace-state.ts";
import { useWorkspaceFields, useWorkspaceStore } from "../workspace.ts";
import { maxTitleLength, type Discussion, type Implementation } from "@octave/contracts";
import { useState } from "react";
import { Icon, Menu } from "../controls.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { ReviewButton } from "../review/draft-comments.tsx";
import { paneKeys } from "../shortcuts.ts";
import { PaneButton } from "./pane-button.tsx";

const knowledgeDescription = "What the agent is told besides your message";

export interface HeaderActions {
  onRename: (title: string) => void;
  onClose: () => void;
  onLinks: () => void;
  onDrop: (implementation: Implementation) => void;
  onQuickFix: () => void;
  onScope: () => void;
  onIdeas: () => void;
  onRecords: () => void;
  onHandoff: () => void;
}

interface HeaderProps {
  discussion: Discussion;
  implementation: Implementation | undefined;
  panes: DiscussionPanes;
  isWorking: boolean;
  coreStopped: boolean;
  selectProblem: (state: WorkspaceState) => string;
  actions: HeaderActions;
}

export function Header({ discussion, implementation, panes, isWorking, coreStopped, selectProblem, actions }: HeaderProps) {
  const problem = useWorkspaceStore(selectProblem);
  const workspace = useWorkspaceFields(({ projects, repositories }) => ({ projects, repositories }));
  const { onRename, onClose, onLinks, onDrop, onQuickFix, onScope, onIdeas, onHandoff } = actions;
  const [title, setTitle] = useState<string>();
  const projectName = (id: string) => workspace.projects.find((project) => project.id === id)?.name;
  const finish = () => {
    if (title?.trim() && title.trim() !== discussion.title) onRename(title);
    setTitle(undefined);
  };

  const isGoal = implementation?.scope.type === "goal";
  const review = (
    <ReviewButton
      discussion={discussion}
      repositories={workspace.repositories}
      implementation={implementation}
      disabled={coreStopped}
      isOpen={panes.isOpen(discussion.id, "review")}
      onOpen={() => panes.toggle(discussion.id, "review")}
    />
  );

  return (
    <header>
      <div className="title-line">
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
      </div>
      {implementation && <div className="workspace-actions" />}
      {implementation ? (
        <div className="pane-buttons">
          <PaneButton
            name={isGoal ? "Goal" : "Brief"}
            shortcut={isGoal ? paneKeys.goal : paneKeys.brief}
            isOpen={panes.isOpen(discussion.id, "scope")}
            data-scope
            onToggle={onScope}
          />
          <PaneButton name="Memory" description={knowledgeDescription} shortcut={paneKeys.memory} isOpen={panes.isOpen(discussion.id, "knowledge")} onToggle={() => panes.toggle(discussion.id, "knowledge")} />
          {review}
        </div>
      ) : (
        <>
          <button className="outline header-action" aria-label="Ideas" onClick={onIdeas}>
            <Icon name="idea" />
            <span>Ideas</span>
          </button>
          <button className="outline header-action knowledge-button" aria-label="Knowledge" aria-pressed={panes.isOpen(discussion.id, "knowledge")} aria-description={knowledgeDescription} onClick={() => panes.toggle(discussion.id, "knowledge")}>
            <Icon name="knowledge" />
            <span>Knowledge</span>
          </button>
          {review}
          <button className="primary header-action" aria-label="Handoff" disabled={coreStopped} onClick={onHandoff}>
            <Icon name="arrow" />
            <span>Handoff</span>
          </button>
        </>
      )}
    </header>
  );
}
