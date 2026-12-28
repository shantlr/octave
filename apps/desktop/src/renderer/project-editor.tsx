import { newDiscussion } from "./shortcuts.ts";
import { maxTitleLength, projectColors, type Discussion, type Project, type RepositoryDelivery, type WorkspaceSnapshot } from "@octave/contracts";
import { useState } from "react";
import { AgentFields, describeAgent } from "./agent-choice.tsx";
import { Dialog, Tile } from "./controls.tsx";
import { RepositoriesField, type RepositoryChoice } from "./review/repositories-field.tsx";

const colorNames = ["Purple", "Teal", "Orange", "Plum", "Blue", "Pink"];

interface ProjectEditorProps {
  project: Project | undefined;
  /** How many projects exist, to vary the first color. */
  position: number;
  workspace: WorkspaceSnapshot;
  problem: string;
  /** Resolves to false when the project was not saved. */
  onSave: (project: Project, repositoryPaths: string[], /** Only the changed ones, by repository. */ deliveries: ReadonlyMap<string, RepositoryDelivery>) => Promise<boolean>;
  onClose: () => void;
}

export function ProjectEditor({ project, position, workspace, problem, onSave, onClose }: ProjectEditorProps) {
  const [original] = useState<Project>(() => project ?? { id: `project-${crypto.randomUUID()}`, name: "", color: projectColors[position % projectColors.length]!, agentOverride: null });
  const [edited, setEdited] = useState(original);
  const [originalRepositories] = useState<RepositoryChoice[]>(() => workspace.repositories.filter(({ projectId }) => projectId === project?.id));
  const [repositories, setRepositories] = useState(originalRepositories);
  const [isSaving, setIsSaving] = useState(false);
  const { name, color, agentOverride } = edited;
  const deliveries = new Map(repositories.flatMap(({ id, delivery }) => (id !== undefined && delivery && JSON.stringify(delivery) !== JSON.stringify(originalRepositories.find((known) => known.id === id)?.delivery) ? [[id, delivery] as const] : [])));
  const canSave = name.trim() !== "" && !isSaving;

  return (
    <Dialog shortcuts={!project && !workspace.projects.length ? [{ ...newDiscussion, editing: true, run: onClose }] : []} label={project ? "Project settings" : "New project"} className="editor" isChanged={JSON.stringify([edited, repositories]) !== JSON.stringify([original, originalRepositories])} onClose={onClose}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canSave) return;
          setIsSaving(true);
          if (!(await onSave(edited, repositories.map(({ path }) => path), deliveries))) setIsSaving(false);
        }}
      >
        <h2>{project ? "Project settings" : "New project"}</h2>
        <p className="lead">{project ? "Changes apply to this project only." : "A name is enough. No repository is needed."}</p>
        <label className="field-label" htmlFor="project-name">
          Project name
        </label>
        <div className="project-name">
          <Tile name={name || " "} color={color} />
          <input id="project-name" autoFocus autoComplete="off" maxLength={maxTitleLength} value={name} onChange={({ target }) => setEdited({ ...edited, name: target.value })} />
        </div>
        <div className="colors" role="radiogroup" aria-label="Color">
          {projectColors.map((option, index) => (
            <input key={option} type="radio" name="color" aria-label={colorNames[index]} checked={option === color} style={{ color: option }} onChange={() => setEdited({ ...edited, color: option })} />
          ))}
        </div>
        <AgentFields
          catalog={workspace.catalog}
          others={[
            { value: "inherit", label: `Global default · ${describeAgent(workspace.catalog, workspace.defaultAgent)}` },
            { value: "ask", label: "Ask each time" },
          ]}
          value={agentOverride ? (agentOverride.selection ?? "ask") : "inherit"}
          onChange={(value) => setEdited({ ...edited, agentOverride: value === "inherit" ? null : { selection: typeof value === "string" ? null : value } })}
        />
        <RepositoriesField repositories={repositories} onChange={setRepositories} />
        <footer>
          <span role="alert">{problem}</span>
          <button type="button" className="quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={!canSave}>
            {project ? "Save changes" : "Create project"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

export function LinksDialog({ discussion, projects, problem, onSave, onClose }: { discussion: Discussion; projects: Project[]; problem: string; onSave: (projectIds: string[], researchProjectIds: string[]) => void; onClose: () => void }) {
  const [linked, setLinked] = useState(discussion.linkedProjectIds);
  const original = discussion.researchProjectIds ?? [];
  const [research, setResearch] = useState(original);
  const isChanged = research.length !== original.length || research.some((id) => !original.includes(id)) || linked.length !== discussion.linkedProjectIds.length || linked.some((id) => !discussion.linkedProjectIds.includes(id));
  const others = projects.filter(({ id }) => id !== discussion.homeProjectId);
  return (
    <Dialog label="Show in other projects" className="editor" isChanged={isChanged} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave(linked, research);
        }}
      >
        <h2>Show in other projects</h2>
        <p className="lead">Showing a discussion here only adds a link. Allow research separately to share a project’s repositories with chat and handoff agents.</p>
        <div className="link-list">
          {others.length === 0 && <p>There is no other project yet.</p>}
          {others.map((project) => (
            <div key={project.id} role="group" aria-label={project.name}>
              <label>
                <input type="checkbox" checked={linked.includes(project.id)} onChange={({ target }) => {
                  setLinked(target.checked ? [...linked, project.id] : linked.filter((id) => id !== project.id));
                  if (!target.checked) setResearch(research.filter((id) => id !== project.id));
                }} />
                <Tile {...project} />
                <span>{project.name}</span>
              </label>
              {linked.includes(project.id) && (
                <label className="research-access">
                  <input type="checkbox" checked={research.includes(project.id)} onChange={({ target }) => setResearch(target.checked ? [...research, project.id] : research.filter((id) => id !== project.id))} />
                  Allow repository research
                </label>
              )}
            </div>
          ))}
        </div>
        <footer>
          <span role="alert">{problem}</span>
          <button type="button" className="quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={others.length === 0}>
            Save
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
