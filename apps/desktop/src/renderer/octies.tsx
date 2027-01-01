import { Select } from "./select.tsx";
import { Button } from "./ui/button.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { validSchedule, type Library, type OctieTemplate, type Overrides } from "@octave/contracts";
import { TemplateSession } from "./octie-session.tsx";
import { Model, ScheduleFields, Split, summary } from "./octie-controls.tsx";
import type { WorkspaceData } from "./workspace-state.ts";
import "./octies.css";

interface Props {
  workspace: WorkspaceData;
  source?: string;
  projectId?: string;
}

export function Octies({ workspace, source, projectId }: Props) {
  const [library, setLibrary] = useState<Library>();
  const [from, setFrom] = useState(source);
  const [editing, edit] = useState<string | undefined>(source ? "new" : undefined);
  const [selected, select] = useState("");
  const [error, fail] = useState("");
  const [project, choose] = useState(projectId ?? workspace.projects[0]?.id ?? "");
  useEffect(() => {
    void window.octave.octies().then(setLibrary, () => fail("Couldn’t load templates."));
  }, []);
  const section = useRef<HTMLDivElement>(null);
  const expanded = !!projectId && !!selected;
  useLayoutEffect(() => {
    if (expanded) section.current?.scrollIntoView({ block: "start" });
  }, [expanded]);
  const templates = library?.templates ?? [];
  const current = templates.find(t => t.id === selected);
  const assigned = (id: string) => library?.assignments.find(a => a.templateId === id && a.projectId === project);
  const content = <div className="oct-list">
    {!projectId && <div className="oct-heading"><h2>Templates</h2>
      <button type="button" className="oct-primary" onClick={() => edit("new")}>New template</button>
    </div>}
    {error && <div role="alert">{error}</div>}
    {library && !templates.length && <p>{projectId ? "Create a template in Octies to use it here." : "Describe a recurring task or create a template from a session menu."}</p>}
    {templates.slice().sort((a,b) => projectId ? Number(!!assigned(b.id)) - Number(!!assigned(a.id)) : 0).map(t => {
      const assignment = assigned(t.id);
      return <button type="button" key={t.id} className="oct-item" aria-pressed={selected === t.id} onClick={() => select(t.id)}>
        {projectId && <span aria-hidden="true" className="oct-face">••</span>}
        <span><b>{t.name}</b><small>{t.role}{projectId && assignment && " · " + summary(assignment.overrides.schedule ?? t.schedule)}</small></span>
        <small>{projectId ? assignment ? "Edit" : "+ Set up" : library!.assignments.some(a => a.templateId === t.id) ? "Set up" : "Unassigned"}</small>
      </button>;
    })}
  </div>;
  return <div ref={section} className="octies">
    {projectId && <h2>Octies</h2>}
    {editing ? <TemplateSession workspace={workspace} source={from} template={templates.find(t => t.id === editing)}
      back={() => { setFrom(undefined); edit(undefined); }} saved={next => { setLibrary(next); setFrom(undefined); edit(undefined); }} /> : <>
      {!projectId && <><div className="oct-heading"><strong className="oct-tile">O</strong><h1>Octies</h1></div>
        <nav><b>Templates</b><span>Global Octies</span><span>Run history</span><span>Settings</span></nav></>}
      {current ? <Split initial={projectId ? 54 : 43} editor={<>
        <div className="oct-heading"><h2>{current.name}</h2>
          {!projectId && <button type="button" onClick={() => edit(current.id)}>Edit template</button>}
          <button type="button" aria-label="Close setup" onClick={() => select("")}>×</button></div>
        {!projectId && <Select label="Project" value={project} onChange={choose} options={workspace.projects.map(p => ({ value: p.id, label: p.name }))}/>}
        <Assignment key={JSON.stringify([project,current.id,assigned(current.id)])} template={current} workspace={workspace} project={project}
          initial={assigned(current.id)?.overrides} saved={setLibrary}/>
      </>}>{content}</Split> : content}
    </>}
  </div>;
}

function Assignment({ template, workspace, project, initial, saved }: { template: OctieTemplate; workspace: WorkspaceData; project: string; initial: Overrides | undefined; saved: (library: Library) => void }) {
  const key = "octie.assignment." + JSON.stringify([project,template.id]);
  const [values, update] = useState<Overrides>(() => {
    const cached = sessionStorage.getItem(key);
    return cached ? JSON.parse(cached) : initial ?? {};
  });
  const [reset, resetDays] = useState(0);
  function set(next: Overrides) {
    update(next);
    sessionStorage.setItem(key,JSON.stringify(next));
  }
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const resolved = { ...template, ...values };
  const inherit = (field: keyof Overrides) => <button type="button" className="oct-link" disabled={values[field] === undefined}
    onClick={() => { const next = { ...values }; delete next[field]; set(next); if (field === "schedule") resetDays(n => n+1); }}>
    {values[field] === undefined ? "Template default" : "Use template default"}</button>;
  return <fieldset className="oct-card" disabled={busy}>
    <p>{template.role}</p>
    <Model workspace={workspace} value={resolved.model} change={model => { if (model) set({ ...values, model }); }}/>
    {inherit("model")}
    <ScheduleFields key={reset} value={resolved.schedule} change={schedule => set({ ...values, schedule })}/>
    {inherit("schedule")}
    <p><strong>What to read</strong><br/>{template.read}</p>
    <label>Instructions<textarea rows={5} value={resolved.instructions} onChange={e => set({ ...values, instructions: e.target.value })}/></label>
    {inherit("instructions")}
    <p><strong>What to return</strong><br/>{template.result}</p>
    {error && <div role="alert">{error}</div>}
    <Button type="button" className="oct-primary oct-save" disabled={!project || !resolved.instructions.trim() || !validSchedule(resolved.schedule)} onClick={() => {
      wait(true);
      return window.octave.assignOctie(project, template.id, values).then(next => { sessionStorage.removeItem(key); saved(next); }, () => fail("Couldn’t save project settings. Try again.")).finally(() => wait(false));
    }}>{initial ? "Save changes" : "Assign to project"}</Button>
  </fieldset>;
}
