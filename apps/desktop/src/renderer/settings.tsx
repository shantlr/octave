import { resolveAgent, type AgentDefault, type Discussion, type Project, type WorkspaceSnapshot } from "@octave/contracts";
import { AgentFields, describeAgent } from "./agent-choice.tsx";
import { Dialog, Icon, Tile } from "./controls.tsx";

export type SettingsPage = { section: "agents" } | { section: "projects"; projectId?: string };

interface SettingsProps {
  revision: string | undefined;
  page: SettingsPage;
  workspace: WorkspaceSnapshot;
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
  const { page, workspace, problem, onPage, onClose, onDefaultAgent } = props;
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
        {props.revision && <small className="build-revision">Build {props.revision}</small>}
      </nav>
      <div className="settings-page" key={`${page.section} ${project?.id}`}>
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
  const closed = discussions.filter(({ closedAt }) => closedAt !== null).sort((a, b) => b.closedAt!.localeCompare(a.closedAt!));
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
