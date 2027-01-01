import { Checkbox } from "./controls.tsx";
import { OctiePicture } from "./octie-picture.tsx";
import { Select } from "./select.tsx";
import { Button } from "./ui/button.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { nextOctieReset, defaultBudget, effectiveRunner, type GlobalOctie, type OctieBudget, validSchedule, type Library, type OctieTemplate, type Overrides } from "@octave/contracts";
import { TemplateSession } from "./octie-session.tsx";
import { Model, ScheduleFields, Split, summary } from "./octie-controls.tsx";
import type { WorkspaceData } from "./workspace-state.ts";
import "./octies.css";

interface Props {
  workspace: WorkspaceData;
  initialTab?:string;
  templateId?:string;
  onRun?:(id:string)=>void;
  source?: string;
  projectId?: string;
}

export function Octies({ workspace, source, projectId, initialTab,templateId,onRun }: Props) {
  const [tab, show] = useState(initialTab ?? "Templates");
  const global = tab === "Global Octies";
  const [library, setLibrary] = useState<Library>();
  const [from, setFrom] = useState(source);
  const [editing, edit] = useState<string | undefined>(source ? "new" : undefined);
  const [selected, select] = useState(templateId ?? "");
  const [error, fail] = useState("");
  const [project, choose] = useState(projectId ?? workspace.projects[0]?.id ?? "");
  useEffect(() => {
    void assignmentWrites.then(()=>window.octave.octies()).then(setLibrary, () => fail("Couldn’t load templates."));
  }, []);
  useEffect(()=>{
    if (tab!=="Settings" && !global) return;
    let active=true;
    const refresh=async()=>{
      const data=await window.octave.octies().catch(()=>undefined);
      if (active && data) setLibrary(previous=>previous ? {...previous,used:data.used??0,preparation:data.preparation??{}} : data);
    };
    void refresh();
    const timer=setInterval(()=>void refresh(),5000);
    return ()=>{active=false;clearInterval(timer);};
  },[tab,global]);
  const section = useRef<HTMLDivElement>(null);
  const expanded = !!projectId && !!selected;
  useLayoutEffect(() => {
    if (expanded) section.current?.scrollIntoView({ block: "start" });
  }, [expanded]);
  const projectRunner = effectiveRunner(workspace.runnerPreferences,project,"discussion");
  const runs = workspace.discussions.filter(d=>d.octie).sort((a,b)=>b.octie!.started-a.octie!.started);
  const templates = library?.templates ?? [];
  const current = templates.find(t => t.id === selected);
  const assigned = (id: string) => global ? library?.globals?.find(a => a.templateId === id) : library?.assignments.find(a => a.templateId === id && a.projectId === project);
  const content = <div className={global ? "oct-list oct-global" : "oct-list"}>
    {!projectId && <div className="oct-heading"><h2>{tab}</h2>
      <button type="button" className="oct-primary" onClick={() => edit("new")}>New template</button>
    </div>}
    {error && <div role="alert">{error}</div>}
    {global && Object.entries(library?.preparation ?? {}).filter(([key])=>key.startsWith('["global"')).map(([key,message])=>
      <p role="alert" key={key}>{templates.find(t=>t.id===JSON.parse(key)[1])?.name} · {message}</p>)}
    {library && !templates.length && <p>{projectId ? "Create a template in Octies to use it here." : "Describe a recurring task or create a template from a session menu."}</p>}
    {templates.map(t => {
      const assignment = assigned(t.id);
      return <button type="button" key={t.id} className="oct-item" aria-pressed={selected === t.id} onClick={() => select(t.id)}>
        {(projectId || global) && <OctiePicture id={t.id}/>}
        <span><b>{t.name}</b><small>{t.role}{(projectId || global) && assignment && (assignment.overrides.paused ? " · Paused · " : " · ") + summary(assignment.overrides.schedule ?? t.schedule)}</small></span>
        <small>{projectId || global ? assignment ? "Edit" : "+ Set up" : library!.globals?.some(a => a.templateId === t.id) || library!.assignments.some(a => a.templateId === t.id) ? "Set up" : "Unassigned"}</small>
      </button>;
    })}
  </div>;
  return <div ref={section} className="octies">
    {projectId && <h2>Octies <small>New runs use the discussion runner · {projectRunner === "local" ? "This Mac" :
      workspace.runners?.find(m => m.id === projectRunner)?.name ?? "Unavailable runner"}</small></h2>}
    {editing ? <TemplateSession workspace={workspace} source={from} template={templates.find(t => t.id === editing)}
      back={() => { setFrom(undefined); edit(undefined); }} saved={next => { setLibrary(next); setFrom(undefined); edit(undefined); }} /> : <>
      {!projectId && <><div className="oct-heading"><strong className="oct-tile">O</strong><h1>Octies</h1></div>
        <nav>{["Templates","Global Octies","Run history","Settings"].map(name =>
          <button key={name} aria-current={tab === name ? "page" : undefined} onClick={() => { show(name); select(""); }}>{name}</button>)}</nav></>}
      {tab === "Settings" && library ? <Budget used={library.used??0} initial={library.budget ?? defaultBudget} saved={setLibrary}/> :
       tab === "Run history" ? <div className="oct-list"><h2>Run history</h2>{!runs.length && <p>No runs yet.</p>}
         {runs.map(d=><button className="oct-item" key={d.id} onClick={()=>onRun?.(d.id)}>
           <span><b>{d.title}</b><small>{d.octie!.projects.map(id=>workspace.projects.find(p=>p.id===id)?.name).join(", ")} · {new Date(d.octie!.started).toLocaleString()}</small></span>
           <small>{d.octie!.status==="ended"?"Ended by you":d.octie!.status} · {d.octie!.tokens.toLocaleString()} tokens</small>
         </button>)}</div> :
       current ? <Split initial={projectId ? 54 : 43} editor={<>
        <div className="oct-heading"><OctiePicture id={current.id}/><h2>{current.name}</h2>
          {!projectId && <button type="button" onClick={() => edit(current.id)}>Edit template</button>}
          <button type="button" aria-label="Close setup" onClick={() => select("")}>×</button></div>
        {!projectId && !global && <Select label="Project" value={project} onChange={choose} options={workspace.projects.map(p => ({ value: p.id, label: p.name }))}/>}
        <Assignment key={JSON.stringify([global,project,current.id])} template={current} workspace={workspace} project={project}
          global={global} config={library?.globals?.find(a => a.templateId === current.id)} initial={assigned(current.id)?.overrides} saved={setLibrary}/>
      </>}>{content}</Split> : content}
    </>}
  </div>;
}


// Keep writes ordered even if the editor is closed and reopened mid-save.
let assignmentWrites = Promise.resolve();

function Assignment({ template, workspace, project, initial, saved, global, config }: {
  template: OctieTemplate; workspace: WorkspaceData; project: string; initial: Overrides | undefined;
  saved: (library: Library) => void; global: boolean; config: GlobalOctie | undefined;
}) {
  const key = "octie.setup." + JSON.stringify([global ? null : project,template.id]);
  const [draft, update] = useState<GlobalOctie>(() => {
    const cached = sessionStorage.getItem(key);
    if (cached) {
      const data = JSON.parse(cached) as GlobalOctie;
      if (initial) data.overrides.paused = !!initial.paused;
      return data;
    }
    return global && config ? config : {
      templateId: template.id, overrides: initial ?? {}, combined: false, runner: "local", projects: []
    };
  });
  const values = draft.overrides;
  const [reset, resetDays] = useState(0);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const resolved = { ...template, ...values };
  const valid = (next: GlobalOctie) => {
    const t = { ...template, ...next.overrides };
    return (global ? next.projects.length > 0 : !!project) && !!t.instructions.trim() && validSchedule(t.schedule)
      && [t.inputLimit, t.outputLimit].every(n => n === undefined || (Number.isSafeInteger(n) && n > 0))
      && (t.cap === undefined || (Number.isSafeInteger(t.cap) && t.cap > 0));
  };
  const [pauseRetry,retryPause] = useState(false);
  function persist(next: GlobalOctie, toggle = false) {
    if (toggle) wait(true);
    assignmentWrites = assignmentWrites.then(() => write(next,toggle));
    return assignmentWrites;
  }
  async function write(next: GlobalOctie, toggle:boolean) {
    const snapshot = JSON.stringify(next);
    if (!initial) wait(true);
    try {
      let data = next;
      if (initial) {
        const latest = await window.octave.octies();
        const previous = global ? latest.globals?.find(g=>g.templateId===template.id) :
          latest.assignments.find(a=>a.templateId===template.id && a.projectId===project);
        if (!previous) throw new Error("Missing assignment");
        data = toggle
          ? { ...next, ...(global ? previous : {}), overrides:{...previous.overrides,paused:!!next.overrides.paused} }
          : { ...next, overrides:{...next.overrides,paused:!!previous.overrides.paused} };
      }
      const library = await (global ? window.octave.configureGlobal(data) :
        window.octave.assignOctie(project, template.id, data.overrides));
      if (toggle) {
        update(next);
        sessionStorage.setItem(key,snapshot);
        retryPause(false);
        fail("");
      }
      if (!toggle && sessionStorage.getItem(key) === snapshot) sessionStorage.removeItem(key);
      saved(library);
    } catch {
      if (toggle) {
        retryPause(true);
        fail("Couldn’t change the saved schedule state.");
      } else if (sessionStorage.getItem(key) === snapshot) fail("Couldn’t save changes. Your edits are still here.");
    } finally { if (toggle || !initial) wait(false); }
  }
  function change(next: GlobalOctie) {
    retryPause(false);
    update(next);
    sessionStorage.setItem(key,JSON.stringify(next));
    fail("");
    if (initial && valid(next)) void persist(next);
  }
  const set = (overrides: Overrides) => change({ ...draft, overrides });
  const togglePause = () => {
    const overrides = { ...values, paused: !values.paused };
    if (initial) void persist({ ...draft, overrides },true);
    else set(overrides);
  };
  const inherit = (field: keyof Overrides) => <button type="button" className="oct-link" disabled={values[field] === undefined}
    onClick={() => { const next = { ...values }; delete next[field]; set(next); if (field === "schedule") resetDays(n => n+1); }}>
    {values[field] === undefined ? "Template default" : "Use template"}</button>;
  const runner = draft.runner;
  const machines = workspace.runners ?? [];
  const runnerName = runner === "local" ? "This Mac" : machines.find(m => m.id === runner)?.name ?? "Unavailable runner";
  return <fieldset className="oct-card" disabled={busy}>
    <div className="oct-heading"><b>{template.role}</b><button aria-pressed={!values.paused}
      onClick={togglePause}>{values.paused ? "Paused" : "Enabled"}</button></div>
    {global ? <>
      <strong>Projects</strong>
      <div className="oct-row">{workspace.projects.map(p => {
        const included = draft.projects.includes(p.id);
        return <button key={p.id} aria-pressed={included} onClick={() => change({ ...draft,
          projects: included ? draft.projects.filter(id => id !== p.id) : [...draft.projects,p.id] })}>{p.name}</button>;
      })}</div>
      <div className="oct-row">{["Each project separately","Together"].map((label,i) =>
        <button key={label} aria-pressed={draft.combined === !!i} onClick={() => change({ ...draft, combined: !!i })}>{label}</button>)}</div>
      <Select label="Runner" value={runner} onChange={runner => change({ ...draft, runner })} options={[
        { value: "local", label: "This Mac" },
        ...machines.filter(m => m.enabled).map(m => ({ value: m.id, label: m.name })),
        ...(runner !== "local" && !machines.some(m => m.enabled && m.id === runner)
          ? [{ value: runner, label: runnerName + " · unavailable", disabled: true }] : [])
      ]}/>
    </> : null}
    <div className="oct-reflection">
      <label><Checkbox checked={!!values.reflection} onChange={e => set({ ...values, reflection: e.target.checked })}/>
        Reflect on discussions for Ideas</label>
      {values.reflection && <>
        <small>Review past discussions for suggestions. Limits cover all research in each run.</small>
        <div className="oct-row">
          {(["inputLimit", "outputLimit"] as const).map(key =>
            <label key={key}>{key === "inputLimit" ? "Input tokens" : "Output tokens"}
              <input type="number" min="1" value={values[key] ?? (key === "inputLimit" ? 20000 : 2000)}
                onChange={e => set({ ...values, [key]: Number(e.target.value) })}/>
            </label>)}
        </div>
      </>}
    </div>
    <label>Tokens per run<input type="number" placeholder="No cap" min="1" value={values.cap ?? ""} onChange={e => {
      const next = { ...values };
      if (e.target.value) next.cap = Number(e.target.value);
      else delete next.cap;
      set(next);
    }}/></label>
    <Model workspace={workspace} value={resolved.model} change={model => { if (model) set({ ...values, model }); }}/>
    {inherit("model")}
    <ScheduleFields key={reset} value={resolved.schedule} change={schedule => set({ ...values, schedule })}/>
    {inherit("schedule")}
    <p><strong>What to read</strong><br/>{template.read}</p>
    <label>Instructions<textarea rows={5} value={resolved.instructions} onChange={e => set({ ...values, instructions: e.target.value })}/></label>
    {inherit("instructions")}
    <p><strong>What to return</strong><br/>{template.result}</p>
    {!valid(draft) && <small>Choose a project, valid schedule and instructions. Leave the cap empty or enter a positive whole number.</small>}
    {error && <div role="alert">{error} <Button type="button" onClick={() => pauseRetry ? togglePause() : persist(draft)} disabled={!pauseRetry && !valid(draft)}>Retry</Button></div>}
    {!initial && <Button type="button" className="oct-primary oct-save" disabled={!valid(draft)} onClick={() => persist(draft)}>
      {global ? "Set up global Octie" : "Assign to project"}</Button>}
  </fieldset>;
}

function Budget({ initial, saved,used }: { used:number; initial: OctieBudget; saved: (library: Library) => void }) {
  const [budget, set] = useState(initial);
  const [status, report] = useState("");
  function edit(patch: Partial<OctieBudget>) { set({ ...budget, ...patch }); report(""); }
  return <form className="oct-list oct-budget" onSubmit={async e => {
    e.preventDefault();
    report("Saving…");
    try { saved(await window.octave.setOctieBudget(budget)); report("Saved"); }
    catch { report("Couldn’t save settings. Try again."); }
  }}>
    <h2>Shared weekly budget</h2><small>All Octies across all projects</small>
    <div className="oct-meter">{Math.max(0,initial.tokens-used).toLocaleString()} of {initial.tokens.toLocaleString()} tokens left
      <progress max={initial.tokens} value={used}/><small>{used.toLocaleString()} used this week</small>
    </div>
    <fieldset disabled={status === "Saving…"}>
      <label>Tokens per week<input type="number" min="1" required value={budget.tokens || ""} onChange={e => edit({ tokens: Number(e.target.value) })}/></label>
      <div className="oct-row">
        <div><Select label="Reset day" value={String(budget.day)} onChange={day => edit({ day: Number(day) })}
          options={["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((label,i) => ({ value:String(i),label }))}/></div>
        <label>Time<input type="time" required value={budget.time} onChange={e => edit({ time: e.target.value })}/></label>
      </div>
      <div><Select label="Time zone" value={budget.zone} onChange={zone => edit({ zone })} options={[
        { value:"local", label:"Local · " + Intl.DateTimeFormat().resolvedOptions().timeZone },
        ...["UTC",...Intl.supportedValuesOf("timeZone")].map(value => ({ value,label:value }))
      ]}/></div>
      {budget.time && <small className="oct-next">Next reset · {new Intl.DateTimeFormat("en-GB", {
        ...(budget.zone !== "local" && { timeZone: budget.zone }), weekday:"short", day:"numeric",
        month:"short", hour:"2-digit", minute:"2-digit", timeZoneName:"short"
      }).format(nextOctieReset(budget, Date.now()))}</small>}
      <label className="oct-limit">Simultaneous catch-up runs<input type="number" min="1" required value={budget.concurrency || ""} onChange={e => edit({ concurrency: Number(e.target.value) })}/></label>
      <p>Across all projects, the oldest eligible catch-ups start first. Regular runs are unaffected.</p>
      <button className="oct-primary">Save settings</button> <span role="status">{status}</span>
    </fieldset>
  </form>;
}
