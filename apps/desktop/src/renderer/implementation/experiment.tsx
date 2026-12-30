import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { experimentOf, maxGoalLength, type AgentDefault, type ExperimentRequest, type Implementation } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { useWorkspaceStore } from "../workspace.ts";
import { entriesOf } from "../conversation/selectors.ts";
import { SubmitButton } from "../ui/submit-button.tsx";
import "./experiment.css";

type View = { mode: "brief" | "results" | "delivery"; id?: string };
const Navigation = createContext<{ show: (view: View) => void; open: (id: string) => void } | null>(null);

export function FindingsCard({ submissionId, entryId, children }: { submissionId: string; entryId: string; children: ReactNode }) {
  const nav = useContext(Navigation);
  const work = useWorkspaceStore(state => state.workspace?.implementations.find(item => experimentOf(item)?.shares.some(s => s.submissionId === submissionId)));
  const experiment = experimentOf(work);
  if (!nav || !work || !experiment) return children;
  const index = experiment.shares.findIndex(s => s.submissionId === submissionId);
  const share = experiment.shares[index]!;
  return <section className="experiment-card" data-message={entryId}>
    <button onClick={() => nav.open(work.discussionId)}>{work.scope.title} ↗</button> <small>Experiment · Update {index + 1}</small>
    <h3>{share.findings.split("\n")[0]}</h3>
    <details><summary>Compare approaches</summary><Comparison text={share.findings} /></details>
    {share.note && <p>{share.note}</p>}
    <button onClick={() => nav.open(work.discussionId)}>{experiment.started ? "Open implementation" : "Open experiment"}</button>
    {!experiment.started && <button onClick={() => nav.show({ mode: "delivery", id: work.id })}>Review delivery brief</button>}
  </section>;
}

function Comparison({ text }: { text: string }) {
  return <div className="experiment-comparison">{text.split(/\n\s*\n/).map((part, i) => <div key={i}>{part}</div>)}</div>;
}

export function ExperimentWorkspace({ children, work, open, launch, agent, discussionId }: {
  children: (show: (view: View) => void, close: () => void, visible: boolean) => ReactNode;
  work: Implementation | undefined;
  open: (id: string) => void;
  launch: (question: string) => void;
  agent: AgentDefault;
  discussionId: string;
}) {
  const [view, setView] = useState<View | null>(experimentOf(work) ? { mode: "results" } : null);
  const linked = useWorkspaceStore(state => view?.mode === "brief" ? state.workspace?.implementations : undefined);
  const selected = useWorkspaceStore(state => state.workspace?.implementations.find(item => item.id === view?.id));
  const target = selected ?? work;
  const experiment = experimentOf(target);
  const latest = useWorkspaceStore(state => target && experiment && !experiment.started ? entriesOf(target.discussionId)(state).findLast(entry => entry.role === "agent") : undefined);
  const [question, setQuestion] = useState("");
  const [criteria, setCriteria] = useState("");
  const [draft, setDraft] = useState<{ id: string; revision: number; text: string }>();
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const pane = useRef<HTMLElement>(null);
  const [confirmation, setConfirmation] = useState<number>();
  const show = (next: View) => {
    setView(next);
    setProblem("");
    setConfirmation(undefined);
    requestAnimationFrame(() => {
      pane.current?.focus();
      pane.current?.querySelector("article")?.scrollTo(0, 0);
    });
  };
  const close = () => setView(null);
  const review = view?.mode === "delivery";
  const send = async (action: ExperimentRequest["action"]) => {
    if (!target || !experiment) return;
    setBusy(true);
    const result = await window.octave.implementations.experiment({
      implementationId: target.id, revision: String(action === "start" ? confirmation : experiment.revision),
      text: action === "save" ? draft?.text ?? "" : note, action, entryId: latest?.id ?? null,
      selection: agent ?? target.agent,
    }).catch((error: unknown) => { setProblem(String(error)); return undefined; });
    setBusy(false);
    setConfirmation(undefined);
    if (!result) return;
    if (result.status !== "saved") {
      setProblem(result?.status === "stale" ? "The brief changed. Review the latest revision." : "Could not continue. Check both sessions are idle and open, then retry.");
      return;
    }
    setProblem("");
    if (action === "save") setDraft(undefined);
    if (action === "share") { setNote(""); open(target.planningDiscussionId!); }
    if (action === "start") { show({ mode: "results" }); open(target.discussionId); }
  };
  const editing = draft && draft.id === target?.id ? draft : undefined;
  const title = view?.mode === "brief" ? "Experiment brief" : experiment?.started ? "Implementation" : review ? "Delivery brief" : latest ? "Findings" : "Experiment brief";
  return <Navigation.Provider value={{ show, open }}>
    {children(show, close, !!view)}
    {view && <aside className="experiment-pane" tabIndex={-1} ref={pane} aria-label={title}>
      <header>{title}<button aria-label="Close pane" onClick={close}><Icon name="close" /></button></header>
      <article>
        {view.mode === "brief" ? <>
          {linked?.filter(item => item.planningDiscussionId === discussionId && experimentOf(item)).map(item => <p key={item.id}>
            <button onClick={() => open(item.discussionId)}>{item.scope.title} ↗</button>
            {!experimentOf(item)?.started && <button onClick={() => show({ mode: "delivery", id: item.id })}>Review delivery brief</button>}
          </p>)}
          <h2>What do you want to test?</h2>
          <textarea aria-label="Experiment question" value={question} onChange={event => setQuestion(event.target.value)} />
          <h3>What to judge</h3>
          <textarea aria-label="What to judge" value={criteria} onChange={event => setCriteria(event.target.value)} />
          <p>Compare promising approaches in a separate worktree. Include the creative goal and earlier feedback from Discussion.</p>
        </> : target && experiment && <>
          {experiment.started ? <>
            <small className="experiment-progress">{target.completion?.status ?? "In progress"}</small><h2>{target.scope.title}</h2>
            <p>Delivery brief · Revision {experiment.revision}</p><p>{experiment.requirements}</p>
            <b><Icon name="check" small /> Experiment retained</b>
            <details><summary>Review experiment findings</summary><p>{experiment.question}</p>
              {experiment.shares.map(share => <Comparison key={share.submissionId} text={share.findings} />)}
              {experiment.finalFindings && experiment.finalFindings !== experiment.shares.at(-1)?.findings && <Comparison text={experiment.finalFindings} />}
            </details>
          </> : review ? <>
            <small>Shared with {work ? "Discussion" : "Experiment"} · Revision {experiment.revision}</small>
            <h2>{target.scope.title}</h2>
            {editing ? <>
              <label>Delivery requirements and acceptance checks<textarea value={editing.text} onChange={event => setDraft({ ...editing, text: event.target.value })} /></label>
              {editing.revision !== experiment.revision && <p>The brief changed. Review the latest revision before editing again.</p>}
              <button onClick={() => setDraft(undefined)}>Review latest revision</button>
              <button disabled={busy || !editing.text.trim() || editing.revision !== experiment.revision} onClick={() => void send("save")}>Save revision</button>
            </> : <>
              <h3>Requirements and acceptance checks</h3><p>{experiment.requirements}</p>
              <button onClick={() => setDraft({ id: target.id, revision: experiment.revision, text: experiment.requirements })}>{experiment.revision ? "Edit brief" : "Define delivery requirements"}</button>
            </>}
            <p>Existing worktree · {target.branch}</p>
            {confirmation !== undefined && (confirmation === experiment.revision ? <h3>Start implementation in this worktree?</h3> : <p>The brief changed. Review this revision before starting.</p>)}
          </> : <>
            <details open={!latest}><summary>Experiment brief</summary><p>{experiment.question}</p></details>
            {latest && <><h2>{latest.text.split("\n")[0]}</h2>
              {latest.text.includes("\n") && <Comparison text={latest.text.slice(latest.text.indexOf("\n")).trim()} />}<small>{experiment.shares.length ? "Earlier findings shared · Discussion" : "Ready to share with Discussion"}</small>
              <details><summary>Add a note</summary><textarea aria-label="Optional note" placeholder="Add a note or share as is…" value={note} onChange={event => setNote(event.target.value)} /></details></>}
          </>}
        </>}
        {problem && <p role="alert">{problem}</p>}
      </article>
      <footer>
        {view.mode === "brief" ? <SubmitButton className="primary" disabled={!question.trim() || !criteria.trim() || question.length + criteria.length + 20 > maxGoalLength} onClick={() => launch(question.trim() + "\n\nWhat to judge\n" + criteria.trim())}>Handoff…</SubmitButton>
        : target && experiment && (experiment.started ? <button onClick={() => open(target.planningDiscussionId!)}>Open discussion</button>
        : review ? <>
          <button onClick={() => work ? show({ mode: "results" }) : close()}>Back</button>
          <SubmitButton className="primary" disabled={busy || !!editing || !experiment.revision} onClick={() => confirmation === experiment.revision ? void send("start") : setConfirmation(experiment.revision)}>{confirmation === experiment.revision ? "Start implementation" : "Handoff…"}</SubmitButton>
        </> : <>
          <button onClick={() => show({ mode: "delivery", id: target.id })}>Review delivery brief</button>
          <SubmitButton className="primary" disabled={busy || !latest} onClick={() => void send("share")}>{experiment.shares.length ? "Update Discussion" : "Share findings"}</SubmitButton>
        </>)}
      </footer>
    </aside>}
  </Navigation.Provider>;
}
