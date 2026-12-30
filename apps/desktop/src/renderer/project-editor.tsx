import type { WorkspaceData } from "./workspace-state.ts";
import { projectColors, thinkingLevelsFor, unlessOff, type Discussion, type Project } from "@octave/contracts";
import { useState } from "react";
import { RunnerDefaults } from "./runner-choice.tsx";
import { Checkbox, Dialog, Tile } from "./controls.tsx";
import { ModelFields } from "./model-choice.tsx";
import { defaultName } from "./model-options.ts";
import { SubmitButton } from "./ui/submit-button.tsx";

const palette = {
  Purple: projectColors[0], Plum: projectColors[3], Blue: projectColors[4], Teal: projectColors[1],
  Green: "#70a152", Orange: projectColors[2], Red: "#cc5869", Pink: projectColors[5],
};

export function ProjectOptions({ project, workspace, onChange, children, creating }: { creating?: boolean; project: Project; workspace: WorkspaceData; onChange: (project: Project) => void; children?: React.ReactNode }) {
  const { color, agentOverride } = project;
  return (
    <>
      <section className="project-box">
        {children}
        <div className="field">
          Project color
          <div className="colors" role="radiogroup" aria-label="Color">
            {Object.entries(palette).map(([name, option]) => (
              <input key={option} type="radio" name="color" aria-label={name} checked={option === color} style={{ color: option }} onChange={() => onChange({ ...project, color: option })} />
            ))}
          </div>
        </div>
      </section>
      <h2>Model</h2>
      <ModelFields
        label="Default model"
        hint="Used for new discussions in this project."
        none="Ask each time"
        catalog={workspace.catalog}
        pins={workspace.pinnedModels}
        others={[
          { name: `Global default · ${describeDefault(workspace)}`, agent: unlessOff(workspace.catalog, workspace.defaultAgent), badge: "Global", isChosen: agentOverride === null, onChoose: () => onChange({ ...project, agentOverride: null }) },
          { name: "Ask each time", agent: null, isChosen: agentOverride !== null && agentOverride.selection === null, onChoose: () => onChange({ ...project, agentOverride: { selection: null } }) },
        ]}
        value={agentOverride?.selection ?? null}
        onChange={(selection) => onChange({ ...project, agentOverride: { selection } })}
      >
        {!creating && <RunnerDefaults workspace={workspace} projectId={project.id} />}
      </ModelFields>
    </>
  );
}

/** With the thinking level, which has no row of its own while the project follows. */
function describeDefault({ catalog, defaultAgent }: WorkspaceData) {
  const agent = unlessOff(catalog, defaultAgent);
  if (!agent) return "Ask each time";
  const backend = catalog.backends.find(({ id }) => id === agent.backendId);
  const level = backend && thinkingLevelsFor(backend, agent.modelId).find(({ id }) => id === agent.thinkingId);
  return [defaultName(catalog, agent), level?.name ?? agent.thinkingId].filter(Boolean).join(" · ");
}

export function LinksDialog({ discussion, projects, problem, onSave, onClose }: { discussion: Discussion; projects: Project[]; problem: string; onSave: (projectIds: string[], researchProjectIds: string[]) => Promise<void>; onClose: () => void }) {
  const [linked, setLinked] = useState(discussion.linkedProjectIds);
  const original = discussion.researchProjectIds ?? [];
  const [research, setResearch] = useState(original);
  const isChanged = research.length !== original.length || research.some((id) => !original.includes(id)) || linked.length !== discussion.linkedProjectIds.length || linked.some((id) => !discussion.linkedProjectIds.includes(id));
  const [isSaving, setIsSaving] = useState(false);
  const others = projects.filter(({ id }) => id !== discussion.homeProjectId);
  return (
    <Dialog label="Show in other projects" className="editor" isChanged={isChanged} onClose={onClose}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (isSaving) return;
          setIsSaving(true);
          await onSave(linked, research);
          setIsSaving(false);
        }}
      >
        <h2>Show in other projects</h2>
        <p className="lead">Showing a discussion here only adds a link. Allow research separately to share a project’s repositories with chat and handoff agents.</p>
        <div className="link-list">
          {others.length === 0 && <p>There is no other project yet.</p>}
          {others.map((project) => (
            <div key={project.id} role="group" aria-label={project.name}>
              <label>
                <Checkbox checked={linked.includes(project.id)} onChange={({ target }) => {
                  setLinked(target.checked ? [...linked, project.id] : linked.filter((id) => id !== project.id));
                  if (!target.checked) setResearch(research.filter((id) => id !== project.id));
                }} />
                <Tile {...project} />
                <span>{project.name}</span>
              </label>
              {linked.includes(project.id) && (
                <label className="research-access">
                  <Checkbox checked={research.includes(project.id)} onChange={({ target }) => setResearch(target.checked ? [...research, project.id] : research.filter((id) => id !== project.id))} />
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
          <SubmitButton disabled={isSaving || others.length === 0}>Save</SubmitButton>
        </footer>
      </form>
    </Dialog>
  );
}
