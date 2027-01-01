import { OctiePicture } from "../octie-picture.tsx";
import type { WorkspaceState } from "../workspace-state.ts";
import { useWorkspaceFields, useWorkspaceStore } from "../workspace.ts";
import { maxTitleLength, type Discussion, type Implementation } from "@octave/contracts";
import { useState, type RefObject } from "react";
import { Icon, Menu } from "../controls.tsx";
import { OpenWorktree } from "../editors/open-worktree.tsx";
import type { DiscussionPanes } from "../panes.ts";
import { useExpandShortcut } from "../studio/use-expand-key.ts";
import type { StudioControl } from "../studio/use-studio.ts";
import { paneKeys } from "../shortcuts.ts";
import { TerminalButton } from "../terminal/terminal-button.tsx";
import { PaneButton } from "./pane-button.tsx";

const knowledgeDescription = "What the agent is told besides your message";

export interface HeaderActions {
  onExperiment: (question: string) => void;
  onRename: (title: string) => void;
  onOctieSettings?: (cap:boolean)=>void;
  onTemplate: (id: string) => void;
  onClose: () => void;
  onLinks: () => void;
  onDrop: (implementation: Implementation) => void;
  onQuickFix: () => void;
  onScope: () => void;
  onRecords: () => void;
  onHandoff: () => void;
  onEditor: () => void;
}

interface HeaderProps {
  message: RefObject<HTMLTextAreaElement | null>;
  discussion: Discussion;
  implementation: Implementation | undefined;
  panes: DiscussionPanes;
  studio: StudioControl;
  isWorking: boolean;
  coreStopped: boolean;
  selectProblem: (state: WorkspaceState) => string;
  actions: HeaderActions;
}

export function Header({ message, discussion, implementation, studio, panes, isWorking, coreStopped, selectProblem, actions }: HeaderProps) {
  const problem = useWorkspaceStore(selectProblem);
  const workspace = useWorkspaceFields(({ projects }) => ({ projects }));
  const { onRename, onClose, onLinks, onDrop, onQuickFix, onScope } = actions;
  const [title, setTitle] = useState<string>();
  useExpandShortcut(discussion, studio, !implementation);
  const projectName = (id: string) => workspace.projects.find((project) => project.id === id)?.name;
  const finish = () => {
    if (title?.trim() && title.trim() !== discussion.title) onRename(title);
    setTitle(undefined);
  };

  const isGoal = implementation?.scope.type === "goal" && !implementation.scope.experiment;
  const brief = (
    <PaneButton
      name={isGoal ? "Goal" : "Brief"}
      shortcut={isGoal ? paneKeys.goal : paneKeys.brief}
      icon="brief"
      main={!implementation}
      editing={!implementation}
      isOpen={panes.isOpen(discussion.id, implementation ? "scope" : "brief")}
      data-scope={!!implementation || undefined}
      onToggle={implementation ? onScope : () => panes.toggle(discussion.id, "brief")}
    />
  );
  return (
    <header className={implementation ? "implementation-header" : "discussion-header"}>
      <div className="title-line">
        {discussion.octie && title === undefined ? (
          <>
            <OctiePicture id={discussion.octie.templateId} size={28}/>
            <div className="oct-run-title">
              <strong title={discussion.title}>{discussion.title} · {discussion.octie.role}</strong>
              <small>{discussion.octie.combined ? discussion.octie.projects.length+" projects" : projectName(discussion.homeProjectId)}
                {" · "}{new Date(discussion.octie.started).toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"})}</small>
            </div>
          </>
        ) : <><span className="home">{projectName(discussion.homeProjectId)}</span><span aria-hidden>/</span></>}
        {title === undefined ? (
          <>
            {!discussion.octie && <strong title={discussion.title}>{discussion.title}</strong>}
            <Menu label="Discussion menu" className="quiet" icon={<Icon name="down" />}>
              <button disabled={coreStopped} onClick={() => setTitle(discussion.title)}>
                Rename
              </button>
              <button disabled={coreStopped} onClick={onLinks}>
                Show in other projects…
              </button>
              <button disabled={coreStopped} onClick={() => actions.onTemplate(discussion.id)}>Create Octie template</button>
              {!implementation && <button disabled={coreStopped} onClick={actions.onRecords}>Decisions &amp; brief history</button>}
              <button disabled={coreStopped || isWorking} title={isWorking ? "Stop the agent first" : undefined} onClick={onClose}>
                Close discussion
              </button>
              {implementation ? (
                <button disabled={coreStopped} title={implementation.isDropped ? "Changes no file and no branch" : "Changes no file and no branch now. Storage settings say what is deleted after the discussion closes."} onClick={() => onDrop(implementation)}>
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
      {implementation && <OpenWorktree implementation={implementation} stopped={coreStopped} onEditor={actions.onEditor} />}
      <div className="pane-buttons">
        {implementation && brief}
        {!implementation && <PaneButton name="Studio" editing icon="studio" shortcut={paneKeys.studio} isOpen={studio.isOpen(discussion.id)} onToggle={() => studio.toggle(discussion.id)} />}
        <PaneButton name="Memory" editing={!implementation} icon="knowledge" description={knowledgeDescription} shortcut={paneKeys.memory} isOpen={panes.isOpen(discussion.id, "knowledge")} onToggle={() => panes.toggle(discussion.id, "knowledge")} />
        <TerminalButton discussion={discussion} panes={panes} editing={!implementation} />
        {implementation && !(implementation.scope.type === "goal" && implementation.scope.experiment?.started === false) && implementation.branch !== null && <PaneButton name="Review" editingIn={message} icon="changes" shortcut={paneKeys.review} disabled={coreStopped} isOpen={panes.isOpen(discussion.id, "review")} onToggle={(source) => panes.toggle(discussion.id, "review", source)} />}
        {!implementation && brief}
      </div>
    </header>
  );
}
