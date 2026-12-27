import { sidebarWidths, type Discussion, type InstanceSummary, type Project, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { DiscussionList } from "./discussion-list.tsx";
import { isMac } from "./shortcuts.ts";
import mark from "../../../../docs/brand/octave-mark.svg";
import { Icon, Menu, Tile } from "./controls.tsx";
import { useResizableWidth } from "./resize.ts";
import { describeStatus, needsPerson } from "./implementation/words.ts";
import type { SettingsPage } from "./settings.tsx";

interface SidebarProps {
  initialWidth: number;
  instance: InstanceSummary;
  workspace: WorkspaceSnapshot | undefined;
  selectedId: string | undefined;
  /** The project on screen, when it is not the one of the selected discussion. */
  projectId: string | undefined;
  unread: ReadonlySet<string>;
  coreStopped: boolean;
  onSelect: (discussionId: string) => void;
  newDialogOpen: boolean;
  onNewProject: () => void;
  onNewDiscussion: (projectId: string) => void;
  onSettings: (page: SettingsPage) => void;
  onEditProject: (project: Project) => void;
  onIdeas: (projectId: string) => void;
  onQuickFix: (projectId: string) => void;
}

export function Sidebar({ initialWidth, instance, workspace, selectedId, projectId, unread, coreStopped, onSelect, newDialogOpen, onNewProject, onNewDiscussion, onSettings, onEditProject, onIdeas, onQuickFix }: SidebarProps) {
  const { width, dividerProps } = useResizableWidth({ label: "Resize sidebar", initial: initialWidth, limits: sidebarWidths, side: "left", save: (next) => window.octave.saveSidebarWidth(next) });
  const { projects = [], requests = [], implementations = [] } = workspace ?? {};
  const discussions = workspace?.discussions.filter(({ closedAt }) => closedAt === null) ?? [];
  const current = discussions.find(({ id }) => id === selectedId);
  // Projects without open work are in the settings. The order never changes by itself.
  const active = projects.filter(({ id }) => discussions.some(({ homeProjectId, linkedProjectIds }) => homeProjectId === id || linkedProjectIds.includes(id)));
  const target = projects.find(({ id }) => id === (projectId ?? current?.homeProjectId)) ?? projects[0];
  // Closed work waits for nobody.
  const waiting = [...requests.filter(({ status }) => status === "pending"), ...implementations.filter(needsPerson)].filter(({ discussionId }) => discussions.some(({ id }) => id === discussionId));

  // Keep the latest order even when closing the last row hides a project.
  const [orders, setOrders] = useState<Record<string, string[] | undefined>>({});
  function saveOrder(projectId: string, ids: string[]) {
    const previous = orders[projectId];
    setOrders((current) => ({ ...current, [projectId]: ids }));
    void window.octave.saveSidebarOrder(projectId, ids).catch(() => {
      setOrders((current) => current[projectId] === ids ? { ...current, [projectId]: previous } : current);
    });
  }

  const newButton = useRef<HTMLButtonElement>(null);
  const shortcut = isMac ? "⌘N" : "Ctrl+N";
  useEffect(() => {
    const start = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "n" || event.metaKey !== isMac || event.ctrlKey === isMac || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      if (event.repeat) return;
      const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
      if (!dialog) newButton.current?.click();
      else if (newDialogOpen) dialog.requestClose();
    };
    window.addEventListener("keydown", start);
    return () => window.removeEventListener("keydown", start);
  }, [newDialogOpen]);

  const row = (discussion: Discussion, home?: string) => (
    <>
      {implementations.some(({ discussionId }) => discussionId === discussion.id) && <Icon name="implementation" />}
      <span className="title" title={discussion.title}>
        {discussion.title}
      </span>
      {/* A linked row is a reference. Its status shows once, under the home project. */}
      {home === undefined ? <small>{statusOf(discussion.id, workspace!, unread)}</small> : <small className="link">from {home}</small>}
    </>
  );

  return (
    <>
      <nav className="sidebar" aria-label="Workspace" style={{ width }}>
        <div className="brand">
          <img src={mark} alt="" width="36" height="22" />
          Octave
        </div>
        <button ref={newButton} className="new-discussion" aria-keyshortcuts={isMac ? "Meta+N" : "Control+N"} title={target ? `In ${target.name} (${shortcut})` : shortcut} disabled={coreStopped} onClick={() => (target ? onNewDiscussion(target.id) : onNewProject())}>
          <Icon name="plus" /> New discussion <small aria-hidden="true">{shortcut}</small>
        </button>
        <button className="needs-you" disabled={waiting.length === 0} onClick={() => waiting[0] && onSelect(waiting[0].discussionId)}>
          Needs you
          <span className="count" data-testid="needs-you-count">
            {waiting.length}
          </span>
        </button>
        <div className="projects-heading">
          Projects
          <button className="quiet" aria-label="New project" title="New project" disabled={coreStopped} onClick={onNewProject}>
            <Icon name="plus" />
          </button>
        </div>
        <div className="projects">
          {active.map((project) => (
            <section key={project.id} aria-label={project.name}>
              <div className="project-heading">
                <h2>
                  <Tile {...project} />
                  <span>{project.name}</span>
                </h2>
                <Menu label={`${project.name} menu`} className="quiet" icon={<Icon name="more" />}>
                  <button disabled={coreStopped} onClick={() => onNewDiscussion(project.id)}>
                    New discussion
                  </button>
                  <button disabled={coreStopped} onClick={() => onQuickFix(project.id)}>
                    Quick fix…
                  </button>
                  <button onClick={() => onIdeas(project.id)}>Ideas</button>
                  <button onClick={() => onSettings({ section: "projects", projectId: project.id })}>History</button>
                  <button disabled={coreStopped} onClick={() => onEditProject(project)}>
                    Project settings
                  </button>
                </Menu>
              </div>
              <DiscussionList
                order={orders[project.id] ?? workspace?.sidebarOrders?.[project.id]}
                onOrder={(ids) => saveOrder(project.id, ids)}
                selectedId={selectedId}
                onSelect={onSelect}
                discussions={[
                  ...discussions.filter(({ homeProjectId }) => homeProjectId === project.id),
                  ...discussions.filter(({ linkedProjectIds }) => linkedProjectIds.includes(project.id)),
                ]}
              >
                {(discussion) => row(discussion, discussion.homeProjectId === project.id ? undefined : projects.find(({ id }) => id === discussion.homeProjectId)?.name)}
              </DiscussionList>
            </section>
          ))}
        </div>
        <button className="open-settings" aria-keyshortcuts="Meta+, Control+," disabled={!workspace} onClick={() => onSettings({ section: "agents" })}>
          <Icon name="settings" /> Settings <kbd>⌘ ,</kbd>
        </button>
        {instance.profileKind !== "personal" && (
          <footer className="instance">
            <strong data-testid="profile" title={instance.profileId}>
              {instance.profileId}
            </strong>
            <span title={instance.branch}>
              {instance.scenario} · {instance.branch}
            </span>
          </footer>
        )}
      </nav>
      <div className="divider" {...dividerProps} />
    </>
  );
}

function statusOf(discussionId: string, { runs, requests, implementations }: WorkspaceSnapshot, unread: ReadonlySet<string>) {
  if (requests.some((request) => request.discussionId === discussionId && request.status === "pending")) return "Needs you";
  const implementation = implementations.find((candidate) => candidate.discussionId === discussionId);
  const preparation = implementation && describeStatus(implementation);
  if (preparation) return preparation;
  const latest = runs.findLast((run) => run.discussionId === discussionId);
  if (latest?.status === "streaming" || latest?.status === "stopping") return "Working";
  if (unread.has(discussionId)) return "New";
  if (latest?.status === "failed") return "Failed";
  return latest?.status === "interrupted" ? "Interrupted" : "";
}
