import type { WorkspaceData } from "./workspace-state.ts";
import { defaultDelivery, maxTitleLength, overrideCleanup, type CleanupKind, type CleanupWait, type Project } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DeliveryFields } from "./completion/delivery-fields.tsx";
import { CleanupOverrideFields } from "./cleanup-fields.tsx";
import { GitTab } from "./commits/git-tab.tsx";
import { Icon, Tile } from "./controls.tsx";
import { SetupCommand } from "./setup-command.tsx";
import { ProjectOptions } from "./project-editor.tsx";
import type { RepositoryChoice } from "./review/repositories-field.tsx";
import { repositoryProblems } from "./review/review-text.ts";
import { HistoryTab } from "./history/history-tab.tsx";
import type { ProjectPlace } from "./workspace-state.ts";
import type { useProjectChanges } from "./project-changes.ts";
import { Button } from "./ui/button.tsx";
import "./project-page.css";

interface Props {
  changes: ReturnType<typeof useProjectChanges>;
  project: Project;
  workspace: WorkspaceData;
  memoryVersion: number;
  place: ProjectPlace;
  onNavigate: (place: ProjectPlace) => void;
  onCommitDetailsWidth: (width: number) => Promise<unknown>;
  onReopen: (id: string) => Promise<boolean>;
  onOpen: (id: string) => void;
  disabled: boolean;
}

export function ProjectPage(props: Props) {
  const { project, workspace, memoryVersion, place, onNavigate, onReopen, onOpen, onCommitDetailsWidth } = props;
  const edits = props.changes(project, workspace.repositories.filter(repo => repo.projectId === project.id));
  const content = useRef<HTMLElement>(null);
  // The Git tab has its controls beside the tabs, and keeps what they do to itself.
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { content.current?.scrollTo(0, 0); }, [place]);
  return (
    <main className="project-page tabbed">
      <header>
        <Tile {...edits.project} /><h1>{edits.project.name}</h1>
        {!!edits.saved && place.tab === "Settings" && <Saved key={edits.saved} at={edits.saved} />}
      </header>
      <div className="project-bar">
        <nav aria-label="Project">
          {(["Settings", "Knowledge", "History", "Git"] as const).map(tab => (
            <button key={tab} aria-current={tab === place.tab ? "page" : undefined} onClick={() => onNavigate({ ...place, tab })}>{tab}</button>
          ))}
        </nav>
        <div className="project-tools" ref={setToolbar} />
      </div>
      {place.tab === "Git" ? (
        <GitTab projectId={project.id} repositories={workspace.repositories.filter(repo => repo.projectId === project.id)} toolbar={toolbar} detailsWidth={workspace.commitDetailsWidth} onDetailsWidth={onCommitDetailsWidth} />
      ) : place.tab === "History" ? (
        <HistoryTab project={project} workspace={workspace} coreStopped={props.disabled} onReopen={onReopen} onOpen={onOpen} />
      ) : <section className="project-content" ref={content}><article>
        {place.tab === "Settings" && <ProjectForm edits={edits} workspace={workspace} disabled={props.disabled} />}
        {place.tab === "Knowledge" && <ProjectKnowledge id={project.id} version={memoryVersion} />}
      </article></section>}
    </main>
  );
}

function Saved({ at }: { at: number }) {
  const [visible, setVisible] = useState(() => Date.now() - at < 1600);
  return visible ? <output onAnimationEnd={() => setVisible(false)}><Icon name="check" small /> Saved</output> : null;
}

function ProjectKnowledge({ id, version }: { id: string; version: number }) {
  const [items, setItems] = useState<{ id: string; text: string }[] | null>();
  useEffect(() => {
    let current = true;
    void window.octave.memory.project(id).then(result => { if (current) setItems(result); }, () => { if (current) setItems(null); });
    return () => { current = false; };
  }, [id, version]);
  return <>
    <h2>Knowledge</h2>
    {items === null ? <p role="alert">Could not load project knowledge.</p> : items?.length ?
      <ul className="rows">{items.map(item => <li className="row" key={item.id}>{item.text}</li>)}</ul> :
      <p className="none">{items ? "Nothing here yet." : "Loading…"}</p>}
  </>;
}

function ProjectForm({ edits, workspace, disabled }: Pick<Props, "workspace" | "disabled"> & { edits: ReturnType<Props["changes"]> }) {
  const { project, repositories, failures, save } = edits;
  const [name, setName] = useState<string>();
  const [problem, setProblem] = useState("");
  const [choosing, setChoosing] = useState(false);
  const change = (label: string, apply: (original: Project) => Project) => save({ kind: "project", label, apply });
  const chooseCleanup = (kind: CleanupKind, wait: CleanupWait | null) => {
    change(kind === "branches" ? "merged branch cleanup" : "discussion compression", current => {
      const { cleanup: previous, ...others } = current;
      const cleanup = overrideCleanup(previous, kind, wait);
      return { ...others, ...(cleanup && { cleanup }) };
    });
  };
  const saveList = (next: RepositoryChoice[]) => save({ kind: "repositories", label: "repository list", repositories: next });

  async function choose(index: number, path?: string) {
    setProblem("");
    setChoosing(true);
    try {
      const result = await window.octave.review.chooseRepository(path?.trim() || undefined);
      if (result.status === "cancelled") return;
      if (result.status === "rejected") return setProblem(repositoryProblems[result.reason]);
      if (repositories.some((repo, i) => i !== index && repo.path === result.path)) return setProblem("This repository is in the list already.");
      if (repositories[index]?.path === result.path) return;
      const repo = { path: result.path, name: result.name };
      saveList(index === repositories.length ? [...repositories, repo] : repositories.with(index, repo));
    } catch {
      setProblem("Could not choose a folder. Try again.");
    } finally {
      setChoosing(false);
    }
  }

  return (
    <form aria-label="Project settings" onSubmit={event => event.preventDefault()}>
      <fieldset disabled={disabled}>
        {failures.length > 0 && <div className="project-errors">
          {failures.map(failure => <div role="alert" key={failure.kind === "delivery" ? failure.id : failure.label}>
            Could not save {failure.label}. <button type="button" className="outline" onClick={() => save(failure)}>Retry</button>
          </div>)}
        </div>}
        <h2>General</h2>
        <ProjectOptions project={project} workspace={workspace} onChange={({ color, agentOverride }) => {
          if (color !== project.color) change("project color", current => ({ ...current, color }));
          else change("default model", current => ({ ...current, agentOverride }));
        }}>
          <label className="field">Project name
            <input type="text" maxLength={maxTitleLength} value={name ?? project.name} onBlur={() => { if (name?.trim()) setName(undefined); }}
              onChange={({ target }) => {
                setName(target.value);
                const value = target.value.trim();
                if (value) change("project name", current => ({ ...current, name: value }));
              }} />
          </label>
          {name !== undefined && !name.trim() && <div role="alert">Enter a project name.</div>}
        </ProjectOptions>
        <h2>Repositories</h2>
        <fieldset role="region" className="project-box" aria-label="Repositories" disabled={choosing}>
          {repositories.map((repo, index) => (
            <div className="project-repo" key={repo.path}>
              <div className="field">
                <Icon name="repository" />
                <input type="text" aria-label="Repository path" defaultValue={repo.path}
                  onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
                  onBlur={({ currentTarget }) => {
                    const path = currentTarget.value;
                    currentTarget.value = repo.path;
                    if (path !== repo.path) void choose(index, path);
                  }} />
                <Button type="button" className="outline" workingText="Browse" onClick={() => choose(index, repo.path)}>Browse…</Button>
                <button type="button" className="quiet" aria-label="Remove repository" onClick={() => saveList(repositories.filter((_, i) => i !== index))}><Icon name="close" /></button>
              </div>
              {repo.id && <DeliveryFields key={repo.id} repositoryId={repo.id} name={repo.name} delivery={repo.delivery ?? defaultDelivery}
                onChange={delivery => save({ kind: "delivery", id: repo.id!, label: `merge settings for ${repo.name}`, delivery })} />}
            </div>
          ))}
          {problem && <div role="alert">{problem}</div>}
          <Button type="button" className="add-path" onClick={() => choose(repositories.length)}><Icon name="plus" />Add repository</Button>
        </fieldset>
        <h2>Implementation</h2>
        <SetupCommand key={project.id} saved={project.setupCommand} repositories={repositories}
          save={setupCommand => change("setup command", current => ({ ...current, setupCommand }))} />
        <h2>Cleanup</h2>
        <section className="project-box" aria-label="Cleanup">
          <CleanupOverrideFields override={project.cleanup} timing={workspace.cleanupTiming} onChange={chooseCleanup} />
        </section>
      </fieldset>
    </form>
  );
}
