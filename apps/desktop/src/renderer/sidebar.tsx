import { ClosedRows, useClosedRows } from "./closed-rows.tsx";
import { QuickAction } from "./quick-action.tsx";
import { RecentSessions } from "./recent-sessions.tsx";
import { SessionLabel } from "./session-label.tsx";
import { sessionStatus } from "./session-status.ts";
import { useWorkspaceStore } from "./workspace.ts";
import { useShallow } from "zustand/react/shallow";
import { useSessionSelection } from "./session-selection.tsx";
import { useShortcuts } from "./ui/keys.ts";
import { sidebarWidths, type Discussion, type InstanceSummary, type UpdateState } from "@octave/contracts";
import { useRef, useState } from "react";
import { UpdateNotice } from "./updates/update-notice.tsx";
import { SubscriptionRow } from "./subscription-row.tsx";
import { useSessionClose } from "./session-close.tsx";
import { useSessionNotes } from "./session-notes.tsx";
import { lookForEditors } from "./editors/editors.ts";
import { FolderProblem, OpenRepositoryItems, useFolderOpener } from "./editors/open-folder.tsx";
import type { ShownBrief } from "./brief/use-brief.ts";
import { inOrder } from "./in-order.ts";
import { ProjectList } from "./project-list.tsx";
import { DiscussionList } from "./discussion-list.tsx";
import { ariaKeys, isMac, label, newDiscussion, openIdeasKey, settingsKey } from "./shortcuts.ts";
import { OctaveLogo } from "./logo/octave-logo.tsx";
import { Icon, Menu, Tile } from "./controls.tsx";
import { ResizeHandle } from "./resize-handle.tsx";
import type { SettingsPage } from "./settings.tsx";

interface SidebarProps {
  initialWidth: number;
  instance: InstanceSummary;
  updateNotice: UpdateState | undefined;
  /** Undefined when there is no update. */
  updateHint: string | undefined;
  selectedId: string | undefined;
  /** The project on screen, when it is not the one of the selected discussion. */
  projectId: string | undefined;
  coreStopped: boolean;
  /** The expanded Studio lies over it. */
  covered: boolean;
  onSelect: (discussionId: string) => void;
  shownBrief: ShownBrief | undefined;
  onBrief: (brief: ShownBrief) => void;
  onNewProject: () => void;
  onNewDiscussion: (projectId: string) => void;
  onSettings: (page: SettingsPage) => void;
  /** The page that covers the selected discussion. */
  onUsage: () => void;
  page: "usage" | "project" | "ideas" | "new-project" | undefined;
  onProject: (projectId: string, tab?: "History" | "Settings") => void;
  onIdeas: (projectId: string) => void;
  onQuickFix: (projectId: string) => void;
}

export function Sidebar({ onUsage, initialWidth, instance, updateNotice, updateHint, selectedId, projectId, coreStopped, covered, onSelect, shownBrief, onBrief, onNewProject, onNewDiscussion, onSettings, page, onProject, onIdeas, onQuickFix }: SidebarProps) {
  const workspace = useWorkspaceStore(useShallow(({ workspace }) => {
    if (!workspace) return undefined;
    const { projects, discussions, repositories, sidebarOrders, catalog, quotas } = workspace;
    return { projects, discussions, repositories, sidebarOrders, catalog, quotas };
  }));
  const width = useRef(initialWidth);
  const nav = useRef<HTMLElement>(null);
  // On screen at once. The workspace has the order that was saved last.
  const [projectOrder, setProjectOrder] = useState<string[]>();
  const [orderFailed, setOrderFailed] = useState(false);
  const projects = inOrder(workspace?.projects ?? [], projectOrder ?? []);
  const latestOrder = useRef<string[]>(undefined);
  async function saveProjectOrder(ids: string[]) {
    latestOrder.current = ids;
    setProjectOrder(ids);
    setOrderFailed(false);
    try {
      await window.octave.saveProjectOrder(ids);
    } catch {
      // A later move has the whole order, so only its own failure counts.
      if (latestOrder.current !== ids) return;
      setProjectOrder(undefined);
      setOrderFailed(true);
    }
  }
  const discussions = workspace?.discussions.filter(({ closedAt, focus }) => !focus && closedAt === null) ?? [];
  const current = discussions.find(({ id }) => id === selectedId);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const target = projects.find(({ id }) => id === (projectId ?? current?.homeProjectId)) ?? projects[0];
  const [orders, setOrders] = useState<Record<string, string[] | undefined>>({});
  function saveOrder(projectId: string, ids: string[]) {
    const previous = orders[projectId];
    setOrders((current) => ({ ...current, [projectId]: ids }));
    void window.octave.saveSidebarOrder(projectId, ids).catch(() => {
      setOrders((current) => current[projectId] === ids ? { ...current, [projectId]: previous } : current);
    });
  }

  const newButton = useRef<HTMLButtonElement>(null);
  const shortcut = label(newDiscussion);
  useShortcuts("workspace", [
    { ...newDiscussion, editing: true, run: () => newButton.current?.click() },
    { ...openIdeasKey, editing: true, run: () => {
      if (projectId && (page === undefined || page === "project")) onIdeas(projectId);
    } },
  ]);

  const parents = useWorkspaceStore(useShallow(state => sessionStatus(state).parents));
  const open = new Set(discussions.map(item => item.id));
  const byPlan = Map.groupBy(parents, ([, parent]) => parent);
  const closed = useClosedRows(workspace?.discussions ?? [], selectedId, onSelect, coreStopped);
  const close = useSessionClose({ stopped: coreStopped, performClose: closed.close, reveal: discussion => {
    // Any row of it will do, as long as its project is unfolded.
    const place = [target?.id, discussion.homeProjectId, ...discussion.linkedProjectIds].find(id => id && !collapsedProjects[id] && (id === discussion.homeProjectId || discussion.linkedProjectIds.includes(id)));
    if (!place) setCollapsedProjects(previous => ({ ...previous, [discussion.homeProjectId]: false }));
    return place ?? discussion.homeProjectId;
  } });
  const notes = useSessionNotes(coreStopped);
  const folders = useFolderOpener();
  const selection = useSessionSelection(discussions, parents, coreStopped, covered, closed);

  function row(discussion: Discussion, projectId: string, collapsed?: boolean) {
    const home = projects.find(({ id }) => id === discussion.homeProjectId);
    const linked = discussion.homeProjectId !== projectId;
    // Ring one visible copy, preferring the current project and then the home project.
    const activityProject = target && !collapsedProjects[target.id] && discussion.linkedProjectIds.includes(target.id)
      ? target.id
      : collapsedProjects[discussion.homeProjectId]
        ? discussion.linkedProjectIds.find(id => !collapsedProjects[id])
        : discussion.homeProjectId;
    const work = byPlan.get(discussion.id);
    // Closed sessions stay in History, but closing one does not undo its merge.
    const grouped = collapsed !== undefined || !!work?.every(([id]) => !open.has(id));
    // Folded, the row speaks for the sessions below it as well.
    const below = collapsed ? (work ?? []).flatMap(([id]) => discussions.find(item => item.id === id) ?? []) : [];
    return <SessionLabel discussion={discussion} home={home?.name} linked={linked} ring={projectId === activityProject}
      selected={discussion.id === selectedId} implementation={parents.has(discussion.id)} grouped={grouped} collapsed={collapsed}
      below={below} />;
  }

  return (
    <>
      <nav ref={nav} className="sidebar" aria-label="Workspace" style={{ width: width.current }}>
        <div className="brand">
          <OctaveLogo />
          Octave
          <div className="brand-actions">
            {updateHint && (
              <button className="open-updates" aria-label={updateHint} data-tip={updateHint} disabled={!workspace} onClick={() => onSettings({ section: "updates" })}>
                <Icon name="update" />
              </button>
            )}
            <button className="open-settings" aria-label="Settings" data-tip={`Settings   ${label(settingsKey)}`} aria-keyshortcuts={ariaKeys(settingsKey)} disabled={!workspace} onClick={() => onSettings({ section: "agents" })}>
              <Icon name="settings" />
            </button>
          </div>
        </div>
        <button ref={newButton} className="new-discussion" aria-keyshortcuts={ariaKeys(newDiscussion)} title={target ? `In ${target.name} (${shortcut})` : shortcut} disabled={coreStopped} onClick={() => (target ? onNewDiscussion(target.id) : onNewProject())}>
          <span><Icon name="plus" /> New discussion</span> <small aria-hidden="true">{shortcut}</small>
        </button>
        <div className="session-lists">
          <RecentSessions open={discussions} parents={parents} projects={projects} selectedId={selectedId} sessionButton={selection.button} onSelect={onSelect} />
          <div className="project-area">
            <div className="projects-heading">
              Projects
              <button className="quiet" aria-label="New project" title="New project" aria-current={page === "new-project" ? "page" : undefined} disabled={coreStopped} onClick={onNewProject}>
                <Icon name="plus" />
              </button>
            </div>
            <div className="project-list" {...closed.events}>
              <ClosedRows.Provider value={closed.row}>
              <ProjectList onOrder={ids => void saveProjectOrder(ids)} onContextMenu={notes.openFromRow} onScroll={event => {
                event.currentTarget.querySelector<HTMLElement>(".session-row :popover-open")?.hidePopover();
                notes.hide();
              }} sections={projects.map((project) => ({ id: project.id, name: project.name, content: (
                  <>
                    <div className="project-heading">
                      <button className="project-toggle" aria-label={`Toggle ${project.name}`} aria-expanded={!collapsedProjects[project.id]} onClick={() => setCollapsedProjects(previous => ({ ...previous, [project.id]: !previous[project.id] }))}>
                        <Icon name="disclosure" small />
                      </button>
                      <button className="project-link" title={projects.length > 1 ? `Drag or press ${isMac ? "Option" : "Alt"} + ↑ / ↓ to move` : undefined} aria-keyshortcuts={projects.length > 1 ? "Alt+ArrowUp Alt+ArrowDown" : undefined} aria-current={page === "project" && projectId === project.id ? "page" : undefined} onClick={() => onProject(project.id)}>
                        <Tile {...project} />
                        <span>{project.name}</span>
                      </button>
                      <button className="quiet project-ideas" aria-label={`${project.name} ideas`} title={`${project.name} ideas`} aria-current={page === "ideas" && projectId === project.id ? "page" : undefined} onClick={() => onIdeas(project.id)}>
                        <Icon name="idea" />
                      </button>
                      <Menu label={`${project.name} menu`} className="quiet" icon={<Icon name="more" />} onOpen={() => void lookForEditors()}>
                        <button disabled={coreStopped} onClick={() => onNewDiscussion(project.id)}>
                          New discussion
                        </button>
                        <button disabled={coreStopped} onClick={() => onQuickFix(project.id)}>
                          Quick fix…
                        </button>
                        <button onClick={() => onIdeas(project.id)}>Ideas</button>
                        <button onClick={() => onProject(project.id, "History")}>History</button>
                        <button onClick={() => onProject(project.id)}>
                          Project settings
                        </button>
                        <OpenRepositoryItems repositories={workspace?.repositories.filter(({ projectId }) => projectId === project.id) ?? []} stopped={coreStopped} onOpen={folders.open} />
                      </Menu>
                    </div>
                    {folders.problem?.target.type === "repository" && folders.problem.target.projectId === project.id && (
                      <FolderProblem problem={folders.problem} opener={folders} onEditor={() => onSettings({ section: "projects" })} onProject={() => onProject(project.id)} />
                    )}
                    <div className="project-fold" inert={!!collapsedProjects[project.id]}>
                      <DiscussionList
                        actions={discussion => (
                          <>
                            <QuickAction session={discussion} stopped={coreStopped} />
                            {close.actions(discussion, project.id, notes.menuItem(discussion))}
                            {notes.preview(discussion)}
                          </>
                        )}
                        briefs={{ shown: shownBrief, onOpen: onBrief }}
                        below={discussion => close.warning(discussion, project.id)}
                        sessionButton={selection.button}
                        isSelected={selection.has}
                        parents={parents}
                        order={orders[project.id] ?? workspace?.sidebarOrders?.[project.id]}
                        onOrder={(ids) => saveOrder(project.id, ids)}
                        selectedId={selectedId}
                        onSelect={onSelect}
                        discussions={[
                          ...closed.visible.filter(({ homeProjectId }) => homeProjectId === project.id),
                          ...closed.visible.filter(({ linkedProjectIds }) => linkedProjectIds.includes(project.id)),
                        ]}
                      >
                        {(discussion, collapsed) => row(discussion, project.id, collapsed)}
                      </DiscussionList>
                    </div>
                  </>
                ) }))} />
              </ClosedRows.Provider>
              {selection.actions}
              {orderFailed
                ? <div role="alert" className="close-notice"><span>Could not save the order of the projects. The last saved order is back.</span><button aria-label="Dismiss" onClick={() => setOrderFailed(false)}><Icon name="close" /></button></div>
                : selection.notice}
            </div>
          </div>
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
        <div className="sidebar-foot">
          {instance.canUpdate && <UpdateNotice notice={updateNotice} onOpen={() => onSettings({ section: "updates" })} />}
          {workspace && <SubscriptionRow active={page === "usage"} onUsage={onUsage} catalog={workspace.catalog} quotas={workspace.quotas} />}
        </div>
      </nav>
      {close.dialog}
      {notes.editor}
      {selection.dialog}
      <ResizeHandle className="divider" label="Resize sidebar" width={width} pane={nav} limits={sidebarWidths} side="left" save={(next) => window.octave.saveSidebarWidth(next)} />
    </>
  );
}
