import { sidebarWidths, type Discussion, type InstanceSummary, type WorkspaceSnapshot } from "@octave/contracts";
import { useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import mark from "../../../../docs/brand/octave-mark.svg";

interface SidebarProps {
  initialWidth: number;
  instance: InstanceSummary;
  workspace: WorkspaceSnapshot | undefined;
  selectedId: string | undefined;
  unread: ReadonlySet<string>;
  onSelect: (discussionId: string) => void;
}

export function Sidebar({ initialWidth, instance, workspace, selectedId, unread, onSelect }: SidebarProps) {
  const { width, dividerProps } = useResizableWidth(initialWidth);
  const { projects = [], discussions = [], requests = [] } = workspace ?? {};
  const pending = requests.filter(({ status }) => status === "pending");

  const row = (discussion: Discussion, home?: string) => (
    <li key={discussion.id}>
      <button className="discussion" aria-current={discussion.id === selectedId} onClick={() => onSelect(discussion.id)}>
        <span className="title">{discussion.title}</span>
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
        <button className="needs-you" disabled={pending.length === 0} onClick={() => pending[0] && onSelect(pending[0].discussionId)}>
          Needs you
          <span className="count" data-testid="needs-you-count">
            {pending.length}
          </span>
        </button>
        <div className="projects">
          {projects.map((project) => (
            <section key={project.id} aria-label={project.name}>
              <h2>
                <span className="tile" style={{ "--tile": project.color } as CSSProperties} aria-hidden>
                  {project.name[0]}
                </span>
                {project.name}
              </h2>
              <ul>
                {discussions.filter(({ homeProjectId }) => homeProjectId === project.id).map((discussion) => row(discussion))}
                {discussions
                  .filter(({ linkedProjectIds }) => linkedProjectIds.includes(project.id))
                  .map((discussion) => row(discussion, projects.find(({ id }) => id === discussion.homeProjectId)?.name))}
              </ul>
            </section>
          ))}
        </div>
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
  if (latest?.status === "streaming") return "Working";
  if (unread.has(discussionId)) return "New";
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
