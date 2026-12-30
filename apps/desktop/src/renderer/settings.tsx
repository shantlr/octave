import type { WorkspaceData } from "./workspace-state.ts";
import { useEffect, useState } from "react";
import { type NotificationSettings, type AgentDefault, type Discussion, type Project } from "@octave/contracts";
import { RunnerSettings } from "./runner-settings.tsx";
import { AgentSettingsPage } from "./agent-settings.tsx";
import { Checkbox, Dialog, Icon, Tile } from "./controls.tsx";
import { EditorSetting } from "./editors/editor-setting.tsx";
import { MemorySettingsPage } from "./knowledge/memory-settings.tsx";
import { StorageSettingsPage } from "./storage-settings.tsx";
import { isUpdateAvailable, shortRevision } from "./updates/update-words.ts";
import { UpdatesPage } from "./updates/updates-page.tsx";
import type { UpdatesControl } from "./updates/use-updates.ts";

export type SettingsPage = { section: "storage" } | { section: "notifications" } | { section: "agents" } | { section: "runners" } | { section: "memory" } | { section: "updates" } | { section: "projects" };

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
  onProject: (projectId: string) => void;
}

export function Settings(props: SettingsProps) {
  const { page, workspace, problem, updates, onPage, onClose, onDefaultAgent } = props;

  return (
    <Dialog label="Settings" className="settings" onClose={onClose}>
      <nav aria-label="Settings">
        <h2>Settings</h2>
        <button aria-current={page.section === "agents"} onClick={() => onPage({ section: "agents" })}>
          <Icon name="agents" /> Agents
        </button>
        <button aria-current={page.section === "runners"} onClick={() => onPage({ section: "runners" })}>
          <Icon name="terminal" /> Runners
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
      <div className="settings-page" key={page.section}>
        {page.section === "storage" && <StorageSettingsPage workspace={workspace} disabled={props.coreStopped} />}
        {page.section === "updates" && updates && <UpdatesPage updates={updates} />}
        {page.section === "notifications" && <Notifications />}
        {page.section === "memory" && <MemorySettingsPage workspace={workspace} memoryVersion={props.memoryVersion} disabled={props.coreStopped} />}
        {page.section === "runners" && <RunnerSettings machines={workspace.runners ?? []} disabled={props.coreStopped} />}
        {page.section === "agents" && <AgentSettingsPage workspace={workspace} disabled={props.coreStopped} onDefaultAgent={onDefaultAgent} />}
        {page.section === "projects" && <ProjectList {...props} />}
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
            <Checkbox disabled={saving} checked={settings.completed} onChange={(event) => void change({ ...settings, completed: event.target.checked })} />
            <span>Work completed<small>An agent finishes a reply or drafts a brief.</small></span>
          </label>
          <label className="notification-option">
            <Checkbox disabled={saving} checked={settings.attention} onChange={(event) => void change({ ...settings, attention: event.target.checked })} />
            <span>Needs attention<small>An agent asks for permission, work fails, or setup needs a decision.</small></span>
          </label>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

const isIn = (project: Project) => (discussion: Discussion) => discussion.homeProjectId === project.id || discussion.linkedProjectIds.includes(project.id);

function ProjectList({ workspace, onProject, onNewProject }: SettingsProps) {
  return (
    <>
      <h2>Projects</h2>
      <EditorSetting />
      <button className="outline" onClick={onNewProject}>
        <Icon name="plus" /> New project
      </button>
      <ul className="rows">
        {workspace.projects.map((project) => {
          const count = workspace.discussions.filter(isIn(project)).filter(({ closedAt }) => closedAt === null).length;
          return (
            <li key={project.id}>
              <button onClick={() => onProject(project.id)}>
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

export function ProjectHistory({ project, workspace, onReopen }: { workspace: WorkspaceData; project: Project; onReopen: (id: string) => void }) {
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
