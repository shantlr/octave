import { inPaneOrder, lanes } from "./lanes.ts";
import { designReference, emptyBrief, planRows, readDocument, renderBrief, type BriefRevision, type Discussion, type Outcome, type Plan } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Checkbox, Icon } from "../controls.tsx";
import { DesignChoice } from "../handoff/design-choice.tsx";
import { ariaKeys, send } from "../shortcuts.ts";
import { useShortcuts } from "../ui/keys.ts";
import { Markdown } from "../markdown.tsx";
import { ResizeHandle } from "../resize-handle.tsx";
import { designsOf } from "../studio/studio-state.ts";
import { useWorkspaceFields } from "../workspace.ts";
import "./plan.css";

interface Edit { text: string; base: string }
const edits = create<Record<string, Edit | undefined>>(() => ({}));
const selection = create<Record<string,string>>(() => ({}));

interface Props {
  discussion: Discussion;
  plan: Plan;
  disabled: boolean;
  onClose: () => void;
  onImplement: (revision: BriefRevision) => void;
}

export function BriefPlan({ discussion, plan, disabled, onClose, onImplement }: Props) {
  const { id } = discussion;
  const { designs, briefs, briefWork, implementations, projects, decisions } = useWorkspaceFields(({ designs, briefs, briefWork, implementations, projects, decisions }) => ({ designs, briefs, briefWork, implementations, projects, decisions }));
  const saved = briefs[id]!;
  const rows = inPaneOrder(planRows(plan, id, briefWork.revisions, implementations));
  const selected = selection(state => state[id]);
  const { node, run, blocked, status } = rows.find(row => row.node.id === selected) ?? rows[0]!;
  useEffect(() => {
    if (!selected) selection.setState({ [id]: node.id });
  }, [selected, id, node.id]);
  const rail = useRef<HTMLElement>(null);
  const width = useRef(222);
  const key = JSON.stringify([id, node.id]);
  const edit = edits(state => state[key]);
  const setEdit = (next: Edit | undefined) => edits.setState({ [key]: next });
  // The agent can merge a brief into another one while the person edits it. Their text stays until they discard it.
  const orphan = edits(state => Object.keys(state).find(item => {
    const [discussionId, outcome] = JSON.parse(item) as [string, string];
    const left = state[item];
    return left && left.text !== left.base && discussionId === id && !plan.outcomes.some(({ id }) => id === outcome);
  }));
  const orphanText = edits(state => orphan && state[orphan]?.text);
  const before = plan.history?.[node.id]?.before;
  const [marked, setMarked] = useState<string>();
  const conflict = edit && edit.base !== node.document;
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<string>();
  const busy = disabled || saving || !!pending;
  const studio = designsOf(designs, id);
  const pages = studio.approved.filter(page => node.mockups.includes(page.directionId));
  const brief = readDocument({ ...emptyBrief, agentVersion: saved.agentVersion, excludedDecisionIds: decisions.filter(d => d.discussionId === id).map(d => d.id),
    artifacts: [{ id: node.id, label: node.title, kind: "outcome", revision: null }, ...pages.map(page => designReference(page, studio.label(page)))] }, node.document);
  const ready = brief?.goal.trim() && !brief.openQuestions.trim() && !blocked && !run;
  const accepted = briefWork.revisions.find(r => r.id === pending);
  useEffect(() => {
    if (accepted) {
      setPending(undefined);
      onImplement(accepted);
    }
  }, [accepted, onImplement]);

  async function save(next: Outcome) {
    setSaving(true);
    const updated = { ...plan, outcomes: plan.outcomes.map(item => item === node ? next : item) };
    const result = await window.octave.saveBrief(id, { ...saved, plan: updated }).catch(() => undefined);
    setSaving(false);
    if (result?.status === "accepted") {
      if (edits.getState()[key] === edit) setEdit(undefined);
      setProblem("");
    } else setProblem("Could not save. Check the latest brief before retrying.");
  }

  async function approve() {
    if (!brief || !ready || busy) return;
    const revision = "brief-" + crypto.randomUUID();
    setPending(revision);
    const markdown = renderBrief({ discussion, projects, decisions, brief });
    const result = await window.octave.briefs.approve(id, revision, brief, markdown).catch(() => undefined);
    if (result?.status !== "accepted") {
      setPending(undefined);
      setProblem("Approval failed. Review the current draft and mockups.");
    }
  }

  useShortcuts("workspace", ready && !edit && !busy ? [{ ...send, run: () => void approve() }] : []);
  const layout = lanes(rows.map(row => row.node));
  return <div className="brief-plan">
    <aside ref={rail} aria-label="Dependency lanes" style={{ width: width.current }}>
      <header>Briefs · {rows.length}</header>
      {rows.map(({ node: item, status: state }, index) => <div key={item.id}>
        {layout[index]!.independent && !layout[index-1]?.independent && <small>Independent</small>}
        <button type="button" disabled={busy || !!edit} data-state={state} title={item.title + (item.requires.length ? " · After " + item.requires.map(key => rows.find(r => r.node.id === key)?.node.title).join(", ") : "")} aria-pressed={item === node} onClick={() => { selection.setState({ [id]: item.id }); setProblem(""); }}>
          <svg viewBox="0 0 42 68" preserveAspectRatio="none" aria-hidden="true">
            {layout[index]!.paths.map((path, i) => <path key={i} d={path} />)}
            <circle cx={layout[index]!.center} cy="34" r="5" />
          </svg>
          <span>{item.title}<small>{state === "started" ? "Running" : state === "Draft" && readDocument(emptyBrief, item.document)?.openQuestions === "" && item.document.trim() ? "Ready for Handoff" : state}</small></span>
        </button>
      </div>)}
    </aside>
    <ResizeHandle className="divider plan-divider" label="Resize dependency lanes" width={width} pane={rail} limits={{ min: 120, max: 360 }} side="left" room={() => (rail.current?.parentElement?.clientWidth ?? 600)-220} />
    <section>
      <header>
        {!edit && before !== undefined && <button className="quiet" aria-pressed={marked === key} onClick={() => setMarked(marked === key ? undefined : key)}>Changes</button>}
        {edit && <button className="quiet" disabled={busy} onClick={() => setEdit(undefined)}>Cancel</button>}
        {!run && <button className="quiet" disabled={busy} onClick={() => edit ? void save({ ...node, document: edit.text }) : setEdit({ text: node.document, base: node.document })}>{conflict ? "Replace latest" : edit ? "Save" : "Edit"}</button>}
        <button className="quiet" aria-label="Close brief" onClick={onClose}><Icon name="close"/></button>
      </header>
      <article key={node.id} className="brief-page">
        {problem && <p role="alert">{problem}</p>}
        {orphan && <div role="alert">
          <strong>A brief that you were editing is no longer here.</strong>
          <p>It was removed or merged into another brief. Your text was not saved. Copy what you still need.</p>
          <textarea aria-label="Unsaved text of the removed brief" readOnly value={orphanText}/>
          <button type="button" className="quiet" onClick={() => edits.setState({ [orphan]: undefined })}>Discard text</button>
        </div>}
        {conflict && <div role="alert">
          <strong>This brief changed while you were editing.</strong>
          <p>Review the latest text below. Replace latest saves your version. Cancel keeps the latest version.</p>
          <Markdown text={node.document} entryId={null} comments={undefined}/>
        </div>}
        {edit ? <textarea aria-label="Edit brief" value={edit.text} disabled={busy} onChange={event => setEdit({ ...edit, text: event.target.value })}/> : <>
          <small>{status === "started" ? "Running" : status} · {plan.branch === "main" ? node.requires.length ? "Sequential" : "Independent" : "Feature branch"} · Start and merge into {plan.branch}{plan.branch !== "main" && " → main"}</small>
          <h1>{node.title}</h1>
          <Markdown text={node.document} entryId={null} comments={undefined} before={marked === key ? before : undefined}/>
          {pages.map(page => <DesignChoice key={page.id} revision={page} label={studio.label(page)} />)}
          {!run && !!studio.directions.length && <details><summary>Linked mockups · {node.mockups.length}</summary>
            {studio.directions.map(direction => {
              const checked = node.mockups.includes(direction.id);
              return <label key={direction.id}><Checkbox checked={checked} disabled={busy} onChange={() => void save({ ...node, mockups: checked ? node.mockups.filter(key => key !== direction.id) : [...node.mockups, direction.id] })}/>{direction.letter} · {direction.revisions.at(-1)?.title}</label>;
            })}
          </details>}
        </>}
      </article>
      {!run && !edit && <footer><small>{pages.length} approved mockup{pages.length === 1 ? "" : "s"} included</small><button className="primary" aria-keyshortcuts={ariaKeys(send)} disabled={!ready || disabled || saving} aria-disabled={!ready || busy} onClick={() => void approve()}>Handoff</button></footer>}
    </section>
  </div>;
}
