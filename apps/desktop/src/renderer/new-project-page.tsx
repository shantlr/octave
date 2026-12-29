import { maxTitleLength, projectColors, type Project } from "@octave/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { Tile } from "./controls.tsx";
import { ProjectOptions } from "./project-editor.tsx";
import { RepositoriesField, type RepositoryChoice } from "./review/repositories-field.tsx";
import { SubmitButton } from "./ui/submit-button.tsx";
import type { WorkspaceData } from "./workspace-state.ts";
import "./project-page.css";

interface NewProject {
  project: Project;
  /** Every project starts with a discussion. A retry reuses both IDs, so it cannot create a second one. */
  discussionId: string;
  repositories: RepositoryChoice[];
  isSaving: boolean;
  problem: string;
}

/** Outlives the page, so a look at other work loses nothing. Only creating the project or cancelling ends it. */
export function useNewProject() {
  const [draft, setDraft] = useState<NewProject>();
  /** An answer that arrives after the end does not bring the draft back. */
  const change = (changes: Partial<NewProject>) => setDraft((current) => current && { ...current, ...changes });

  return {
    draft,
    change,
    discard: () => setDraft(undefined),
    /** Continues what was started. The position varies the first color. */
    start: (position: number) =>
      setDraft((current) => current ?? {
        project: { id: `project-${crypto.randomUUID()}`, name: "", color: projectColors[position % projectColors.length]!, agentOverride: null },
        discussionId: `discussion-${crypto.randomUUID()}`,
        repositories: [],
        isSaving: false,
        problem: "",
      }),
    /** Resolves to nothing when the project was not created. */
    create: async () => {
      if (!draft || draft.isSaving || !draft.project.name.trim()) return undefined;
      const { project, discussionId, repositories } = draft;
      change({ isSaving: true, problem: "" });
      const result = await window.octave.createProject(project, discussionId).catch(() => undefined);
      if (result?.status !== "accepted") {
        change({ isSaving: false, problem: "The project was not created. Try again." });
        return undefined;
      }
      const saved = repositories.length === 0 || (await window.octave.review.saveRepositories(project.id, repositories.map(({ path }) => path)).then(({ status }) => status === "accepted", () => false));
      setDraft(undefined);
      return { name: project.name.trim(), discussionId, hasRepositories: saved };
    },
  };
}

interface NewProjectPageProps {
  draft: NewProject;
  /** Changes whenever the page is asked for, also while it is open. */
  visit: number | undefined;
  workspace: WorkspaceData;
  coreStopped: boolean;
  onChange: (changes: Partial<NewProject>) => void;
  onCreate: () => void;
  onCancel: () => void;
}

export function NewProjectPage({ draft, visit, workspace, coreStopped, onChange, onCreate, onCancel }: NewProjectPageProps) {
  const { project, repositories, isSaving } = draft;
  const nameField = useRef<HTMLInputElement>(null);
  // Saving disables the fields, which takes the focus away. After a failure it comes back.
  useLayoutEffect(() => { if (!isSaving) nameField.current?.focus(); }, [visit, isSaving]);
  const problem = coreStopped ? "Octave stopped working. Quit and start it again." : draft.problem;

  return (
    <main className="project-page new-project">
      <article>
        <header>
          <Tile name={project.name} color={project.color} />
          <div>
            <h1>New project</h1>
            <p>A name is enough. Everything else can change later.</p>
          </div>
        </header>
        <form
          aria-label="New project"
          onSubmit={(event) => {
            event.preventDefault();
            onCreate();
          }}
        >
          <fieldset disabled={coreStopped || isSaving}>
            <h2>General</h2>
            <ProjectOptions creating project={project} workspace={workspace} onChange={(next) => onChange({ project: next })}>
              <label className="field">
                Project name
                <input ref={nameField} type="text" autoComplete="off" maxLength={maxTitleLength} value={project.name} onChange={({ target }) => onChange({ project: { ...project, name: target.value } })} />
              </label>
            </ProjectOptions>
            <RepositoriesField repositories={repositories} onChange={(next) => onChange({ repositories: next })} />
            <footer>
              <span role="alert">{problem}</span>
              <button type="button" className="quiet" onClick={onCancel}>
                Cancel
              </button>
              <SubmitButton anywhere disabled={coreStopped || isSaving || !project.name.trim()}>Create project</SubmitButton>
            </footer>
          </fieldset>
        </form>
      </article>
    </main>
  );
}
