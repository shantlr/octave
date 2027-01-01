import { OctiePicture } from "./octie-picture.tsx";
import { Button } from "./ui/button.tsx";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { validSchedule, type Library, type OctieTemplate } from "@octave/contracts";
import { applyReply, decide, fields, labels, readSource, start, type Field, type Session } from "./octie-draft.ts";
import { Model, ScheduleFields, Split } from "./octie-controls.tsx";
import type { WorkspaceData } from "./workspace-state.ts";

interface Props {
  workspace: WorkspaceData;
  template?: OctieTemplate | undefined;
  source?: string | undefined;
  back: () => void;
  saved: (library: Library) => void;
}

// A request may finish while another screen is open. Returning to the draft
// must share the same latest edits and request, even during that interval.
function draftStore(key: string, initial: () => Session) {
  const cached = localStorage.getItem(key);
  let snapshot = {
    session: cached ? JSON.parse(cached) as Session : initial(),
    busy: null as "sending" | "saving" | null,
    error: "",
  };
  const listeners = new Set<() => void>();
  function change(patch: Partial<typeof snapshot>) {
    snapshot = { ...snapshot, ...patch };
    if (patch.session) {
      try { localStorage.setItem(key, JSON.stringify(patch.session)); }
      catch { snapshot.error = "Could not keep a local draft. Save before leaving."; }
    }
    for (const listener of listeners) listener();
    if (!listeners.size && !snapshot.busy) stores.delete(key);
  }
  let sourceSnapshot: { id:string; text:string } | undefined;
  const store = {
    async source(id:string) {
      if (sourceSnapshot?.id !== id) sourceSnapshot = {id,text:await readSource(id,window.octave)};
      return sourceSnapshot.text;
    },
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      stores.set(key, store);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && !snapshot.busy) stores.delete(key);
      };
    },
    update: (patch: Partial<Session>) => change({ session: { ...snapshot.session, ...patch } }),
    setBusy: (busy: typeof snapshot.busy) => change({ busy }),
    setError: (error: string) => change({ error }),
  };
  return store;
}
const stores = new Map<string, ReturnType<typeof draftStore>>();

export function TemplateSession({ workspace, template, source, back, saved }: Props) {
  const key = "octie.session." + (template?.id ?? source ?? "new");
  const [store] = useState(() => stores.get(key) ?? draftStore(key, () => start(workspace.defaultAgent,template,source)));
  const { session, busy, error } = useSyncExternalStore(store.subscribe, store.read);
  const { update, setBusy, setError } = store;
  const { draft, input, target, messages } = session;
  const [visible, show] = useState(true);
  const initial = !!source && messages.length === 1;
  const log = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight); }, [messages]);
  function edit(field: Field, text: string) {
    update({ draft: { ...draft, [field]: text }, manual: { ...session.manual, [field]: true } });
  }
  async function send(skip = false, answer = input) {
    if (busy || (!skip && !answer.trim())) return;
    if (!draft.model) { show(true); setError("Choose a model in the draft to continue."); return; }
    setBusy("sending");
    setError("");
    const text = skip ? "Use the source session alone." : answer.trim();
    const question = { user: true, text: target ? labels[target] + " · " + text : text };
    const previous = messages.map(m => [m.user ? "user" : "assistant", m.text]);
    update({ input: "", target: "", messages: [...messages, question] });
    try {
      const context = source ? await store.source(source) : "";
      const prompt = JSON.stringify({ source: context, conversation: previous, draft, target, request: text });
      const reply = await window.octave.askOctie(prompt, draft.model);
      update(applyReply(store.read().session, session, reply));
    } catch {
      update({ messages, input: store.read().session.input || input, target });
      setError("Couldn’t update the draft. Check the source and model, then try again.");
    } finally { setBusy(null); }
  }
  async function save() {
    if (busy || !draft.model) return;
    setBusy("saving");
    setError("");
    try {
      const library = await window.octave.saveOctie({ ...draft, model: draft.model });
      stores.delete(key);
      localStorage.removeItem(key);
      saved(library);
    } catch { setError("Couldn’t save. Your draft is still here."); setBusy(null); }
  }
  const editor = <fieldset className="oct-card" disabled={busy === "saving"}>
    <div className="oct-heading"><h2>Octie template</h2><span>Draft</span><button aria-label="Hide draft" onClick={() => show(false)}>×</button></div>
    {fields.map(field => <div key={field}>
      <div className="oct-row"><label htmlFor={"oct-" + field}>{labels[field]}</label>
        <button className="oct-link" onClick={() => { update({ target: field }); composer.current?.focus(); }}>Ask Octave</button>
      </div>
      {field === "name" || field === "role" ?
        <div className="oct-name">{field==="name" && <OctiePicture id={draft.id}/>}<input id={"oct-" + field} value={draft[field]} onChange={e => edit(field,e.target.value)}/></div> :
        <textarea id={"oct-" + field} rows={field === "instructions" ? 4 : 2} value={draft[field]} onChange={e => edit(field,e.target.value)}/>}
      {field === "name" && <div className="oct-row">{session.names.map(name => <button key={name} className="oct-link" onClick={() => edit("name", name)}>{name}</button>)}</div>}
    </div>)}
    <Model workspace={workspace} value={draft.model} change={model => update({ draft: { ...draft, model } })}/>
    <ScheduleFields value={draft.schedule} change={schedule => update({ draft: { ...draft, schedule } })}/>
    <Button className="oct-primary oct-save" disabled={!!busy || !draft.name.trim() || !draft.instructions.trim() || !draft.model || !validSchedule(draft.schedule)} onClick={() => save()}>Save template</Button>
    <small>{template ? "Inherited settings update on future runs." : "Saving won’t assign a project or start a run."}</small>
  </fieldset>;
  return <section className={visible ? "oct-session" : "oct-session oct-hidden"}>
    <Split editor={editor}>
      <div className="oct-chat">
        <div className="oct-heading"><button className="oct-link" onClick={back}>Octies</button> / <b>{template?.name ?? "New Octie template"}</b><span>Live draft</span>
          <button aria-pressed={visible} onClick={() => show(!visible)}>Draft</button>
        </div>
        <div ref={log} className="oct-log" aria-live="polite">
          {messages.map((m,i) => <div key={i} className={m.user ? "oct-user" : ""}>
            {!m.user && <b>Octave</b>}<div>{m.text}</div>
            {i === messages.length - 1 && !input && !!m.choices?.length && <div className="oct-row oct-choices">
              {m.choices.map(choice => <Button key={choice} onClick={() => send(false, choice)}>{choice}</Button>)}
            </div>}
            {m.changes?.map(c => <details key={c.field} open={c.state === "pending"}>
              <summary>{labels[c.field]} · {c.state === "pending" ? "Review replacement" : c.state}</summary>
              <del>{c.state === "pending" ? draft[c.field] : c.before || "Empty"}</del>
              <ins>{c.after}</ins>
              {c.state === "pending" && <><button onClick={() => update(decide(session,c,"accept"))}>Accept replacement</button>
                <button onClick={() => update(decide(session,c,"keep"))}>Keep current</button></>}
              {c.state === "applied" && <button onClick={() => update(decide(session,c,"undo"))}>Undo</button>}
            </details>)}
          </div>)}
          {busy === "sending" && <small>Updating draft…</small>}
        </div>
        {error && <div role="alert">{error}</div>}
        <div className="oct-compose">
          {target && <button onClick={() => update({ target: "" })}>{labels[target]} ×</button>}
          <textarea ref={composer} aria-label="Template message" value={input} placeholder={initial ? "What should this Octie focus on? (optional)" : "Describe a task…"}
            disabled={!!busy} onChange={e => update({ input: e.target.value })}
            onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void send(initial && !input.trim()); }}/>
          <div className="oct-row"><small>Template session</small>
            {initial && <Button onClick={() => send(true)}>Skip</Button>}
            <Button className="oct-primary" disabled={!!busy || !input.trim()} onClick={() => send()}>Send ⌘↵</Button>
          </div>
        </div>
      </div>
    </Split>
  </section>;
}
