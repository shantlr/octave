import type { WorkspaceData } from "./workspace-state.ts";
import { useEffect, useState } from "react";
import { resolveAgent, type StorageUsage, type NotificationSettings, type AgentDefault, type Discussion, type Project } from "@octave/contracts";
import { AgentFields, describeAgent } from "./agent-choice.tsx";
import { Dialog, Icon, Tile } from "./controls.tsx";
import { MemorySettingsPage } from "./knowledge/memory-settings.tsx";
import { isUpdateAvailable, shortRevision } from "./updates/update-words.ts";
import { UpdatesPage } from "./updates/updates-page.tsx";
import type { UpdatesControl } from "./updates/use-updates.ts";

export type SettingsPage = { section: "storage" } | { section: "notifications" } | { section: "agents" } | { section: "memory" } | { section: "updates" } | { section: "projects"; projectId?: string };

interface SettingsProps {
  revision: string | undefined;
  updates: UpdatesControl | undefined;
  page: SettingsPage;
  workspace: WorkspaceData;
  memoryVersion: number;
  coreStopped: boolean;
  problem: string;
  onPage: (page: SettingsPage) => void;
  onClose: () => void;
  onDefaultAgent: (agent: AgentDefault) => void;
  onNewProject: () => void;
  onEditProject: (project: Project) => void;
  onNewDiscussion: (projectId: string) => void;
  onOpen: (discussionId: string) => void;
  onReopen: (discussionId: string) => void;
  onIdeas: (projectId: string) => void;
}

export function Settings(props: SettingsProps) {
  const { page, workspace, problem, updates, onPage, onClose, onDefaultAgent } = props;
  const project = page.section === "projects" ? workspace.projects.find(({ id }) => id === page.projectId) : undefined;

  return (
    <Dialog label="Settings" className="settings" onClose={onClose}>
      <nav aria-label="Settings">
        <h2>Settings</h2>
        <button aria-current={page.section === "agents"} onClick={() => onPage({ section: "agents" })}>
          <Icon name="agents" /> Agents
        </button>
        <button aria-current={page.section === "projects"} onClick={() => onPage({ section: "projects" })}>
          <Icon name="projects" /> Projects
        </button>
        <button aria-current={page.section === "memory"} onClick={() => onPage({ section: "memory" })}>
          <Icon name="knowledge" /> Memory
        </button>
        <button aria-current={page.section === "notifications"} onClick={() => onPage({ section: "notifications" })}>
          <Icon name="bell" /> Notifications
        </button>
        <button aria-current={page.section === "storage"} onClick={() => onPage({ section: "storage" })}>
          <Icon name="folder" /> Storage
        </button>
        {updates && (
          <button aria-current={page.section === "updates"} onClick={() => onPage({ section: "updates" })}>
            <Icon name="update" /> Updates
            {isUpdateAvailable(updates.state, updates.comparison) && <span className="update-dot" role="img" aria-label="Update available" />}
          </button>
        )}
        {props.revision && <small className="build-revision">Build {shortRevision(props.revision)}</small>}
      </nav>
      <div className="settings-page" key={`${page.section} ${project?.id}`}>
        {page.section === "storage" && <Storage />}
        {page.section === "updates" && updates && <UpdatesPage updates={updates} />}
        {page.section === "notifications" && <Notifications />}
        {page.section === "memory" && <MemorySettingsPage workspace={workspace} memoryVersion={props.memoryVersion} disabled={props.coreStopped} />}
        {page.section === "agents" && (
          <>
            <h2>Agents</h2>
            <p className="lead">The default for every project that has none of its own. A reply that is under way keeps the choice it started with.</p>
            <AgentFields
              catalog={workspace.catalog}
              others={[{ value: "ask", label: "Ask each time" }]}
              value={workspace.defaultAgent ?? "ask"}
              onChange={(value) => onDefaultAgent(typeof value === "string" ? null : value)}
            />
          </>
        )}
        {page.section === "projects" && !project && <ProjectList {...props} />}
        {project && <ProjectPage {...props} project={project} />}
        <p role="alert">{problem}</p>
      </div>
    </Dialog>
  );
}

function Notifications() {
  const [settings, setSettings] = useState<NotificationSettings | null>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void window.octave.notifications().then(setSettings).catch(() => setError("Could not load notification settings."));
  }, []);

  const change = async (next: NotificationSettings) => {
    setSaving(true);
    setError("");
    try {
      setSettings(await window.octave.notifications(next));
    } catch {
      setError("Could not save your notification settings. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <h2>Notifications</h2>
      <p className="lead">{settings === null ? "Desktop notifications are unavailable on this device." : "Choose when Octave sends desktop notifications for this profile. Allow notifications for Octave in your system settings."}</p>
      {settings && (
        <>
          <label className="notification-option">
            <input type="checkbox" disabled={saving} checked={settings.completed} onChange={(event) => void change({ ...settings, completed: event.target.checked })} />
            <span>Work completed<small>An agent finishes a reply or drafts a brief.</small></span>
          </label>
          <label className="notification-option">
            <input type="checkbox" disabled={saving} checked={settings.attention} onChange={(event) => void change({ ...settings, attention: event.target.checked })} />
            <span>Needs attention<small>An agent asks for permission, work fails, or setup needs a decision.</small></span>
          </label>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

const isIn = (project: Project) => (discussion: Discussion) => discussion.homeProjectId === project.id || discussion.linkedProjectIds.includes(project.id);

function ProjectList({ workspace, onPage, onNewProject }: SettingsProps) {
  return (
    <>
      <h2>Projects</h2>
      <p className="lead">The sidebar shows only projects with an open discussion. All of them are here.</p>
      <button className="outline" onClick={onNewProject}>
        <Icon name="plus" /> New project
      </button>
      <ul className="rows">
        {workspace.projects.map((project) => {
          const count = workspace.discussions.filter(isIn(project)).filter(({ closedAt }) => closedAt === null).length;
          return (
            <li key={project.id}>
              <button onClick={() => onPage({ section: "projects", projectId: project.id })}>
                <Tile {...project} />
                <span className="name">{project.name}</span>
                <small>{count === 0 ? "Nothing open" : `${count} open`}</small>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function ProjectPage({ project, workspace, onPage, onEditProject, onNewDiscussion, onOpen, onReopen, onIdeas }: SettingsProps & { project: Project }) {
  const discussions = workspace.discussions.filter(isIn(project));
  const open = discussions.filter(({ closedAt }) => closedAt === null);
  const agent = resolveAgent(workspace.defaultAgent, project, { agent: null });
  return (
    <>
      <button className="quiet back" onClick={() => onPage({ section: "projects" })}>
        <Icon name="back" /> All projects
      </button>
      <h2 className="project-title">
        <Tile {...project} />
        <span>{project.name}</span>
      </h2>
      <p className="lead">
        {describeAgent(workspace.catalog, agent)} · {project.agentOverride ? "Set for this project" : "Global default"}
      </p>
      <div className="row-actions">
        <button className="primary" onClick={() => onNewDiscussion(project.id)}>
          New discussion
        </button>
        <button className="outline" onClick={() => onEditProject(project)}>
          Edit project
        </button>
        <button className="outline" onClick={() => onIdeas(project.id)}>
          Ideas
        </button>
      </div>
      <h3>Open</h3>
      {open.length === 0 && <p className="none">No open discussions.</p>}
      <ul className="rows">
        {open.map(({ id, title }) => (
          <li key={id}>
            <button onClick={() => onOpen(id)}>
              <span className="name">{title}</span>
              <small>Open</small>
            </button>
          </li>
        ))}
      </ul>
      <ProjectHistory project={project} workspace={workspace} onReopen={onReopen} />
    </>
  );
}

export function ProjectHistory({ project, workspace, onReopen }: Pick<SettingsProps, "workspace" | "onReopen"> & { project: Project }) {
  const closed = workspace.discussions.filter(isIn(project)).filter(({ closedAt }) => closedAt !== null).sort((a, b) => b.closedAt!.localeCompare(a.closedAt!));
  return (
    <>
      <h3>History</h3>
      {closed.length === 0 && <p className="none">Closed discussions appear here.</p>}
      <ul className="rows" aria-label="History">
        {closed.map(({ id, title, closedAt }) => (
          <li key={id} className="row">
            <span className="name">
              {title}
              <small>Closed {new Date(closedAt!).toLocaleDateString("en", { dateStyle: "medium" })}</small>
            </span>
            <button className="outline" aria-label={`Reopen ${title}`} onClick={() => onReopen(id)}>
              Reopen
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Storage() {
  const [usage, setUsage] = useState<StorageUsage>();
  const [status, setStatus] = useState("Checking storage…");
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    void window.octave.storage(false).then(result => {
      setUsage(result);
      setStatus("");
    }, () => setStatus("Could not read storage.")).finally(() => setBusy(false));
  }, []);
  const clean = async () => {
    setBusy(true);
    setStatus("Checking closed discussions…");
    try {
      const next = await window.octave.storage(true);
      setUsage(next);
      setStatus(next.eligible ? "Some folders remain. Octave will check again when idle." : "Cleanup complete.");
    } catch {
      setStatus("Could not finish cleanup.");
    } finally {
      setBusy(false);
    }
  };
  return <>
    <h2>Storage</h2>
    <p className="lead">Octave compresses discussions after 24 hours of continuous closure. Reopening restores their files automatically.</p>
    {usage && <dl className="storage-usage">
      {Object.entries({
        Database: usage.database, "Transcript images": usage.images, "Discussion folders": usage.discussions,
        "Archived discussions": usage.archives, "Eligible for compression": usage.eligible, "Reclaimable temporary files": usage.reclaimable,
      }).map(([label, bytes]) => <div key={label}><dt>{label}</dt><dd>{sizeLabel(bytes)}</dd></div>)}
    </dl>}
    <p>Cleanup removes unused transcript images and compresses eligible folders while agents are idle. Compression savings vary.</p>
    <button className="outline" disabled={busy} onClick={() => void clean()}>Clean up now</button>
    <p role="status">{status}</p>
  </>;
}

function sizeLabel(bytes: number) {
  const unit = Math.min(3, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  return (bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " " + ["B", "KB", "MB", "GB"][unit];
}
