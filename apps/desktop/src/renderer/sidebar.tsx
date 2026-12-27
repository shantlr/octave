import { sidebarWidths, type Discussion, type InstanceSummary, type Project, type WorkspaceSnapshot } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { SubscriptionRow } from "./subscription-row.tsx";
import { useSessionClose } from "./session-close.tsx";
import { DiscussionList } from "./discussion-list.tsx";
import { isMac } from "./shortcuts.ts";
import mark from "../../../../docs/brand/octave-mark.svg";
import { Icon, Menu, Tile } from "./controls.tsx";
import { useResizableWidth } from "./resize.ts";
import { describeStatus, isActiveImplementation } from "./implementation/words.ts";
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
  const { projects = [], implementations = [] } = workspace ?? {};
  const discussions = workspace?.discussions.filter(({ closedAt }) => closedAt === null) ?? [];
  const current = discussions.find(({ id }) => id === selectedId);
  // Projects without open work are in the settings. The order never changes by itself.
  const active = projects.filter(({ id }) => discussions.some(({ homeProjectId, linkedProjectIds }) => homeProjectId === id || linkedProjectIds.includes(id)));
  const target = projects.find(({ id }) => id === (projectId ?? current?.homeProjectId)) ?? projects[0];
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

  const byDiscussion = new Map(implementations.map((work) => [work.discussionId, work]));
  const byPlan = Map.groupBy(implementations, (work) => work.planningDiscussionId);
  const openIds = new Set(discussions.map(({ id }) => id));
  const close = useSessionClose(workspace, coreStopped, (id) => statusOf(id, workspace!, unread));

  function row(discussion: Discussion, projectId: string, collapsed?: boolean) {
    const home = projects.find(({ id }) => id === discussion.homeProjectId);
    const linked = discussion.homeProjectId !== projectId;
    const implementation = byDiscussion.get(discussion.id);
    const status = statusOf(discussion.id, workspace!, unread);
    // Closed sessions stay in History, but closing one does not undo its merge.
    const work = byPlan.get(discussion.id);
    const grouped = collapsed !== undefined || work?.every(({ discussionId }) => !openIds.has(discussionId));
    const summary = grouped && work ? groupStatus(work, workspace!) : "";
    const label = status === "Question" ? status : summary || status;
    const foldedStatus = collapsed === false && label === summary;
    return (
      <>
        {implementation && <Icon name="implementation" />}
        <span className="title" title={discussion.title}>{discussion.title}</span>
        {linked ? <small className="link">from {home?.name}</small> : label && (
          <small data-status={label} aria-hidden={foldedStatus}>
            {label === "Working" && <Icon name="working" />}
            {label === "Merged" && <Icon name="merged" />}
            {label}
          </small>
        )}
      </>
    );
  }

  return (
    <>
      <nav className="sidebar" aria-label="Workspace" style={{ width }}>
        <div className="brand">
          <img src={mark} alt="" width="36" height="22" />
          Octave
          <button className="open-settings" aria-label="Settings" data-tip={isMac ? "Settings   ⌘," : "Settings   Ctrl+,"} aria-keyshortcuts="Meta+, Control+," disabled={!workspace} onClick={() => onSettings({ section: "agents" })}>
            <Icon name="settings" />
          </button>
        </div>
        <button ref={newButton} className="new-discussion" aria-keyshortcuts={isMac ? "Meta+N" : "Control+N"} title={target ? `In ${target.name} (${shortcut})` : shortcut} disabled={coreStopped} onClick={() => (target ? onNewDiscussion(target.id) : onNewProject())}>
          <span><span aria-hidden>＋</span> New discussion</span> <small aria-hidden="true">{shortcut}</small>
        </button>
        <div className="projects-heading">
          Projects
          <button className="quiet" aria-label="New project" title="New project" disabled={coreStopped} onClick={onNewProject}>
            <Icon name="plus" />
          </button>
        </div>
        <div className="projects" onScroll={event => event.currentTarget.querySelector<HTMLElement>(".session-row :popover-open")?.hidePopover()}>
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
                actions={close.actions}
                byDiscussion={byDiscussion}
                order={orders[project.id] ?? workspace?.sidebarOrders?.[project.id]}
                onOrder={(ids) => saveOrder(project.id, ids)}
                selectedId={selectedId}
                onSelect={onSelect}
                discussions={[
                  ...discussions.filter(({ homeProjectId }) => homeProjectId === project.id),
                  ...discussions.filter(({ linkedProjectIds }) => linkedProjectIds.includes(project.id)),
                ]}
              >
                {(discussion, collapsed) => row(discussion, project.id, collapsed)}
              </DiscussionList>
            </section>
          ))}
        </div>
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
        {workspace && <SubscriptionRow catalog={workspace.catalog} quotas={workspace.quotas} />}
      </nav>
      {close.dialog}
      <div className="divider" {...dividerProps} />
    </>
  );
}

function statusOf(discussionId: string, { runs, requests, implementations }: WorkspaceSnapshot, unread: ReadonlySet<string>) {
  if (requests.some((request) => request.discussionId === discussionId && request.status === "pending")) return "Question";
  const implementation = implementations.find((candidate) => candidate.discussionId === discussionId);
  const preparation = implementation && describeStatus(implementation);
  if (preparation) return preparation;
  const latest = runs.findLast((run) => run.discussionId === discussionId);
  if (latest?.status === "streaming" || latest?.status === "stopping") return "Working";
  if (unread.has(discussionId)) return "New";
  if (latest?.status === "failed") return "Failed";
  return latest?.status === "interrupted" ? "Interrupted" : implementation ? "In progress" : "";
}

function groupStatus(work: WorkspaceSnapshot["implementations"], { requests, runs }: WorkspaceSnapshot) {
  if (requests.some(({ status, discussionId }) => status === "pending" && work.some((item) => item.discussionId === discussionId))) return "Question";
  const active = work.filter(isActiveImplementation);
  if (active.length) {
    const preparation = active.map(describeStatus).find(Boolean);
    if (preparation) return preparation;
    const working = active.some((item) => {
      const latest = runs.findLast(({ discussionId }) => discussionId === item.discussionId);
      return latest?.status === "streaming" || latest?.status === "stopping";
    });
    return working ? "Working" : "In progress";
  }
  return work.some((item) => item.completion?.status === "merged") ? "Merged" : "Dropped";
}
