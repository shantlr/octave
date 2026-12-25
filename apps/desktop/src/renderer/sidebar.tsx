import { sidebarWidths, type Discussion, type InstanceSummary, type Project, type WorkspaceSnapshot } from "@octave/contracts";
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import mark from "../../../../docs/brand/octave-mark.svg";
import { Icon, Menu, Tile } from "./controls.tsx";
import type { SettingsPage } from "./settings.tsx";

interface SidebarProps {
  initialWidth: number;
  instance: InstanceSummary;
  workspace: WorkspaceSnapshot | undefined;
  selectedId: string | undefined;
  unread: ReadonlySet<string>;
  coreStopped: boolean;
  onSelect: (discussionId: string) => void;
  onNewProject: () => void;
  onNewDiscussion: (projectId: string) => void;
  onSettings: (page: SettingsPage) => void;
  onEditProject: (project: Project) => void;
}

export function Sidebar({ initialWidth, instance, workspace, selectedId, unread, coreStopped, onSelect, onNewProject, onNewDiscussion, onSettings, onEditProject }: SidebarProps) {
  const { width, dividerProps } = useResizableWidth(initialWidth);
  const { projects = [], requests = [] } = workspace ?? {};
  const discussions = workspace?.discussions.filter(({ closedAt }) => closedAt === null) ?? [];
  const current = discussions.find(({ id }) => id === selectedId);
  // Projects without open work are in the settings. The order never changes by itself.
  const active = projects.filter(({ id }) => discussions.some(({ homeProjectId, linkedProjectIds }) => homeProjectId === id || linkedProjectIds.includes(id)));
  const target = projects.find(({ id }) => id === current?.homeProjectId) ?? projects[0];
  const pending = requests.filter(({ status }) => status === "pending");

  const row = (discussion: Discussion, home?: string) => (
    <li key={discussion.id}>
      <button className="discussion" aria-current={discussion.id === selectedId} onClick={() => onSelect(discussion.id)}>
        <span className="title" title={discussion.title}>
          {discussion.title}
        </span>
        {/* A linked row is a reference. Its status shows once, under the home project. */}
        {home === undefined ? <small>{statusOf(discussion.id, workspace!, unread)}</small> : <small className="link">from {home}</small>}
      </button>
    </li>
  );

  return (
    <>
      <nav className="sidebar" aria-label="Workspace" style={{ width }}>
        <div className="brand">
          <img src={mark} alt="" width="27" height="27" />
          Octave
        </div>
        <button className="new-discussion" title={target && `In ${target.name}`} disabled={coreStopped} onClick={() => (target ? onNewDiscussion(target.id) : onNewProject())}>
          <Icon name="plus" /> New discussion
        </button>
        <button className="needs-you" disabled={pending.length === 0} onClick={() => pending[0] && onSelect(pending[0].discussionId)}>
          Needs you
          <span className="count" data-testid="needs-you-count">
            {pending.length}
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
                  <button onClick={() => onSettings({ section: "projects", projectId: project.id })}>History</button>
                  <button disabled={coreStopped} onClick={() => onEditProject(project)}>
                    Project settings
                  </button>
                </Menu>
              </div>
              <ul>
                {discussions.filter(({ homeProjectId }) => homeProjectId === project.id).map((discussion) => row(discussion))}
                {discussions
                  .filter(({ linkedProjectIds }) => linkedProjectIds.includes(project.id))
                  .map((discussion) => row(discussion, projects.find(({ id }) => id === discussion.homeProjectId)?.name))}
              </ul>
            </section>
          ))}
        </div>
        <button className="open-settings" aria-keyshortcuts="Meta+, Control+," disabled={!workspace} onClick={() => onSettings({ section: "agents" })}>
          <Icon name="settings" /> Settings <kbd>⌘ ,</kbd>
        </button>
        <footer className="instance">
          <strong data-testid="profile" title={instance.profileId}>
            {instance.profileId}
          </strong>
          <span title={instance.branch}>
            {instance.scenario} · {instance.branch}
          </span>
        </footer>
      </nav>
      <div className="divider" {...dividerProps} />
    </>
  );
}

function statusOf(discussionId: string, { runs, requests }: WorkspaceSnapshot, unread: ReadonlySet<string>) {
  if (requests.some((request) => request.discussionId === discussionId && request.status === "pending")) return "Needs you";
  const latest = runs.findLast((run) => run.discussionId === discussionId);
  if (latest?.status === "streaming" || latest?.status === "stopping") return "Working";
  if (unread.has(discussionId)) return "New";
  if (latest?.status === "failed") return "Failed";
  return latest?.status === "interrupted" ? "Interrupted" : "";
}

const clamp = (width: number) => Math.min(sidebarWidths.max, Math.max(sidebarWidths.min, Math.round(width)));

function useResizableWidth(initialWidth: number) {
  const [width, setWidth] = useState(initialWidth);
  // Not localStorage: it belongs to the page's address, which changes with each development server.
  const save = (next: number) => void window.octave.saveSidebarWidth(next).catch(() => {});

  const dividerProps = {
    role: "separator",
    "aria-orientation": "vertical" as const,
    "aria-label": "Resize sidebar",
    "aria-valuenow": width,
    "aria-valuemin": sidebarWidths.min,
    "aria-valuemax": sidebarWidths.max,
    tabIndex: 0,
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) setWidth(clamp(event.clientX));
    },
    onLostPointerCapture: () => save(width),
    onKeyDown: (event: KeyboardEvent) => {
      const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      setWidth(clamp(width + step));
      save(clamp(width + step));
    },
  };
  return { width, dividerProps };
}
