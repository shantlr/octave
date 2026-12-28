import type { WorkspaceData } from "./workspace-state.ts";
import { defaultDelivery, maxTitleLength, overrideCleanup, type CleanupKind, type CleanupWait, type Project } from "@octave/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DeliveryFields } from "./completion/delivery-fields.tsx";
import { CleanupOverrideFields } from "./cleanup-fields.tsx";
import { GitTab } from "./commits/git-tab.tsx";
import { Icon, Tile } from "./controls.tsx";
import { ProjectOptions } from "./project-editor.tsx";
import type { RepositoryChoice } from "./review/repositories-field.tsx";
import { repositoryProblems } from "./review/review-text.ts";
import { ProjectHistory } from "./settings.tsx";
import type { ProjectPlace } from "./workspace-state.ts";
import "./project-page.css";

interface Draft {
  project: Project;
  repositories: RepositoryChoice[];
  busy?: boolean;
  problem?: string;
}

// Keep edits through tab changes, discussions and visits to other projects.
export function useProjectDrafts() {
  const [drafts, setDrafts] = useState<Record<string, Draft | undefined>>({});
  return {
    drafts,
    setDraft: (id: string, draft: Draft | undefined) => setDrafts(previous => ({ ...previous, [id]: draft })),
  };
}

interface Props extends ReturnType<typeof useProjectDrafts> {
  project: Project;
  workspace: WorkspaceData;
  memoryVersion: number;
  place: ProjectPlace;
  onNavigate: (place: ProjectPlace) => void;
  onCommitDetailsWidth: (width: number) => Promise<unknown>;
  onReopen: (id: string) => void;
  onSave: (project: Project, repositories: RepositoryChoice[]) => Promise<{ status: string }>;
  disabled: boolean;
}

export function ProjectPage(props: Props) {
  const { project, workspace, memoryVersion, place, onNavigate, onReopen, onCommitDetailsWidth } = props;
  const content = useRef<HTMLElement>(null);
  // The Git tab has its controls beside the tabs, and keeps what they do to itself.
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { content.current?.scrollTo(0, 0); }, [place]);
  return (
    <main className="project-page tabbed">
      <header><Tile {...project} /><h1>{project.name}</h1></header>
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
      ) : <section className="project-content" ref={content}><article>
        {place.tab === "Settings" && <ProjectForm {...props} />}
        {place.tab === "Knowledge" && <ProjectKnowledge id={project.id} version={memoryVersion} />}
        {place.tab === "History" && <ProjectHistory project={project} workspace={workspace} onReopen={onReopen} />}
      </article></section>}
    </main>
  );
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

function ProjectForm({ project, workspace, drafts, setDraft, onSave, disabled }: Props) {
  const [saved, setSaved] = useState(false);
  const original = workspace.repositories.filter(repo => repo.projectId === project.id);
  const draft = drafts[project.id];
  const { project: edited, repositories, busy, problem } = draft ?? { project, repositories: original };
  const changed = JSON.stringify([edited, repositories]) !== JSON.stringify([project, original]);
  const update = (changes: Partial<Draft>) => {
    setSaved(false);
    const next = { project: edited, repositories, ...changes };
    const reset = !next.busy && !next.problem && JSON.stringify([next.project, next.repositories]) === JSON.stringify([project, original]);
    setDraft(project.id, reset ? undefined : next);
  };
  const chooseCleanup = (kind: CleanupKind, wait: CleanupWait | null) => {
    const { cleanup: _, ...others } = edited;
    const cleanup = overrideCleanup(edited.cleanup, kind, wait);
    update({ project: { ...others, ...(cleanup && { cleanup }) } });
  };
  const replace = (index: number, repo: RepositoryChoice) => update({ repositories: repositories.with(index, repo) });

  async function choose(next: RepositoryChoice[], index: number) {
    const path = next[index]!.path.trim();
    const result = await window.octave.review.chooseRepository(path || undefined);
    if (result.status === "cancelled") return;
    if (result.status === "rejected") throw new Error(repositoryProblems[result.reason]);
    if (next.some((repo, i) => i !== index && repo.path.trim() === result.path)) throw new Error("This repository is in the list already.");
    return next.find(repo => repo.path === result.path && repo.name) ?? original.find(repo => repo.path === result.path) ?? { path: result.path, name: result.name };
  }

  async function apply(browse?: number) {
    if (busy || disabled) return;
    update({ busy: true });
    const next = [...repositories];
    try {
      for (const [index, repo] of next.entries()) {
        if (browse !== undefined ? index !== browse : !!repo.name) continue;
        const chosen = await choose(next, index);
        if (!chosen) return update({ repositories: next });
        next[index] = chosen;
        if (browse !== undefined) return update({ repositories: next });
      }
      if ((await onSave(edited, next)).status !== "accepted") return update({ repositories: next, problem: "Could not save all changes. Try again." });
      setDraft(project.id, undefined);
      setSaved(true);
    } catch (error) {
      update({ repositories: next, problem: error instanceof Error ? error.message : "Could not save changes." });
    }
  }

  return (
    <form aria-label="Project settings" onSubmit={event => { event.preventDefault(); if (changed) void apply(); }}>
      <fieldset disabled={disabled || busy}>
        <h2>General</h2>
        <ProjectOptions inline project={edited} workspace={workspace} onChange={project => update({ project })}>
          <label className="field">Project name
            <input type="text" required maxLength={maxTitleLength} value={edited.name} onChange={event => update({ project: { ...edited, name: event.target.value } })} />
          </label>
        </ProjectOptions>
        <h2>Repositories</h2>
        <section className="project-box">
          {repositories.map((repo, index) => (
            <div className="project-repo" key={index}>
              <div className="field">
                <Icon name="code" />
                <input type="text" autoFocus={!repo.path} aria-label="Repository path" placeholder="~/work/repository" required value={repo.path}
                  onChange={event => replace(index, { name: "", path: event.target.value })} />
                <button type="button" className="outline" onClick={() => void apply(index)}>Browse…</button>
                <button type="button" className="quiet" aria-label="Remove repository" onClick={() => update({ repositories: repositories.filter((_, i) => i !== index) })}><Icon name="close" /></button>
              </div>
              {repo.id && <DeliveryFields key={repo.id} repositoryId={repo.id} name={repo.name} delivery={repo.delivery ?? defaultDelivery} onChange={delivery => replace(index, { ...repo, delivery })} />}
            </div>
          ))}
          <button type="button" className="add-path" onClick={() => update({ repositories: [...repositories, { name: "", path: "" }] })}><Icon name="plus" />Add repository</button>
        </section>
        <h2>Cleanup</h2>
        <section className="project-box" aria-label="Cleanup">
          <CleanupOverrideFields override={edited.cleanup} timing={workspace.cleanupTiming} onChange={chooseCleanup} />
        </section>
        <footer>
          {problem ? <span role="alert">{problem}</span> : <small role="status">{saved ? "Changes saved" : repositories.some(repo => !repo.name) ? "Confirm new paths in the folder picker when saving." : ""}</small>}
          {changed && <button type="button" className="quiet" onClick={() => setDraft(project.id, undefined)}>Cancel</button>}
          <button className="primary" disabled={!changed || !edited.name.trim()}>Save changes</button>
        </footer>
      </fieldset>
    </form>
  );
}
