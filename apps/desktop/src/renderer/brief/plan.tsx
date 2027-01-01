import { inPaneOrder, lanes } from "./lanes.ts";
import { designReference, emptyBrief, planProgress, planRows, readDocument, renderBrief, type BriefRevision, type Discussion, type Outcome, type Plan } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Checkbox, Icon } from "../controls.tsx";
import { DesignChoice } from "../handoff/design-choice.tsx";
import { Markdown } from "../markdown.tsx";
import { ResizeHandle } from "../resize-handle.tsx";
import { designsOf } from "../studio/studio-state.ts";
import { SubmitButton } from "../ui/submit-button.tsx";
import { useWorkspaceFields } from "../workspace.ts";
import { DestinationView, useDestination } from "./destination.tsx";
import { FeatureMerge } from "./feature-merge.tsx";
import { countDrafts, explainBrief, isShared, labelOf, needsDestination } from "./plan-words.ts";
import type { BriefControl } from "./use-brief.ts";
import "./plan.css";

interface Edit { text: string; base: string }
const edits = create<Record<string, Edit | undefined>>(() => ({}));
/** Shown instead of a brief: the destination of all of them. */
const destinationPage = "/destination";

interface Props {
  discussion: Discussion;
  plan: Plan;
  control: BriefControl;
  disabled: boolean;
  onClose: () => void;
  onImplement: (revision: BriefRevision) => void;
}

export function BriefPlan({ discussion, plan, control, disabled, onClose, onImplement }: Props) {
  const { id } = discussion;
  const { designs, briefs, briefWork, implementations, features, projects, decisions } = useWorkspaceFields(({ designs, briefs, briefWork, implementations, features, projects, decisions }) => ({ designs, briefs, briefWork, implementations, features, projects, decisions }));
  const feature = features.find((item) => item.id === id);
  const saved = briefs[id]!;
  const rows = inPaneOrder(planRows(plan, id, briefWork.revisions, implementations));
  const selected = control.view(id).briefId;
  const { change } = control;
  const select = (briefId: string) => change(id, { briefId });
  const row = rows.find(row => row.node.id === selected) ?? rows[0]!;
  const { node, run, blocked } = row;
  const isUnsettled = needsDestination(plan, feature);
  // A launched brief fixes the destination, also when it went to main.
  const canPlan = !feature && !rows.some(row => row.run) && (rows.length > 1 || isShared(plan));
  const isPlanning = canPlan && (selected ? selected === destinationPage : isUnsettled);
  const destination = useDestination({ discussion, saved, plan, isShown: isPlanning, onSaved: () => select(rows[0]!.node.id) });
  useEffect(() => {
    // Also when the selected one is gone and another one takes its place. The sidebar marks what is shown.
    if (selected !== node.id && !isPlanning) change(id, { briefId: node.id });
  }, [selected, isPlanning, id, node.id, change]);
  const rail = useRef<HTMLElement>(null);
  const width = useRef(270);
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
  // The sidebar can show another brief while one is being saved.
  const [problem, setProblem] = useState<{ key: string; text: string }>();
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<string>();
  const busy = disabled || saving || !!pending;
  const studio = designsOf(designs, id);
  const pages = studio.approved.filter(page => node.mockups.includes(page.directionId));
  const brief = readDocument({ ...emptyBrief, agentVersion: saved.agentVersion, excludedDecisionIds: decisions.filter(d => d.discussionId === id).map(d => d.id),
    artifacts: [{ id: node.id, label: node.title, kind: "outcome", revision: null }, ...pages.map(page => designReference(page, studio.label(page)))] }, node.document);
  const ready = brief?.goal.trim() && !brief.openQuestions.trim() && !blocked && !run && !isUnsettled && !isPlanning && feature?.merge?.status !== "merging";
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
      setProblem(undefined);
    } else setProblem({ key, text: "Could not save. Check the latest brief before retrying." });
  }

  async function approve() {
    if (!brief || !ready || busy) return;
    const revision = "brief-" + crypto.randomUUID();
    setPending(revision);
    const markdown = renderBrief({ discussion, projects, decisions, brief });
    const result = await window.octave.briefs.approve(id, revision, brief, markdown).catch(() => undefined);
    if (result?.status !== "accepted") {
      setPending(undefined);
      setProblem({ key, text: "Approval failed. Review the current draft and mockups." });
    }
  }

  const layout = lanes(rows.map(row => row.node));
  const { drafts, canMerge } = planProgress(rows);
  const note = isPlanning ? "Implementations start separately through Handoff."
    : feature?.merge?.status === "merged" ? drafts.length ? `${countDrafts(drafts.length)} ${drafts.length === 1 ? "remains" : "remain"} open.` : "All briefs are in main."
    : !run && (!feature || pages.length) ? `${pages.length} approved mockup${pages.length === 1 ? "" : "s"} included`
    : feature && !canMerge ? `Each brief merges into ${plan.branch}.` : "";
  return <div className="brief-plan">
    <header>
      <strong>{discussion.title}</strong><small>/ Briefs</small><span className="push"/>
      {!isPlanning && <>
        {!edit && before !== undefined && <button className="quiet" aria-pressed={marked === key} onClick={() => setMarked(marked === key ? undefined : key)}>Changes</button>}
        {edit && <button className="quiet" disabled={busy} onClick={() => setEdit(undefined)}>Cancel</button>}
        {!run && <SubmitButton type="button" className="quiet" shortcut={!!edit} disabled={busy} workingText={edit && "Saving"} onClick={() => edit ? save({ ...node, document: edit.text }) : setEdit({ text: node.document, base: node.document })}>{conflict ? "Replace latest" : edit ? "Save" : "Edit"}</SubmitButton>}
      </>}
      <button className="quiet" aria-label="Close brief" onClick={onClose}><Icon name="close"/></button>
    </header>
    <div className="plan-body">
      <aside ref={rail} aria-label="Dependency lanes" style={{ width: width.current }}>
        <div className="plan-rail-head">
          <h2>Briefs · {rows.length}</h2>
          {canPlan && <button type="button" className="plan-destination" disabled={busy || !!edit} aria-pressed={isPlanning} onClick={() => select(destinationPage)}><Icon name="branch"/><span>Plan destination</span></button>}
        </div>
        {rows.map((item, index) => <div key={item.node.id}>
          {layout[index]!.independent && !layout[index-1]?.independent && <small>Independent</small>}
          <button type="button" className="plan-row" disabled={busy || !!edit} data-state={item.status} title={item.node.title + (item.node.requires.length ? " · After " + item.node.requires.map(key => rows.find(r => r.node.id === key)?.node.title).join(", ") : "")} aria-pressed={!isPlanning && item === row} onClick={() => { select(item.node.id); setProblem(undefined); }}>
            <svg aria-hidden="true">
              <svg viewBox="0 0 42 68" preserveAspectRatio="none">
                {layout[index]!.paths.map((path, i) => <path key={i} d={path} />)}
              </svg>
              <circle cx={layout[index]!.center} cy="50%" r="5" />
            </svg>
            <span>{item.node.title}<small>{labelOf(item, feature)}</small></span>
          </button>
        </div>)}
      </aside>
      <ResizeHandle className="divider plan-divider" label="Resize dependency lanes" width={width} pane={rail} limits={{ min: 120, max: 360 }} side="left" room={() => (rail.current?.parentElement?.clientWidth ?? 600)-220} />
      <article key={isPlanning ? destinationPage : node.id} className="brief-page"><div className="plan-page">
        {problem?.key === key && <p role="alert">{problem.text}</p>}
        {orphan && <div role="alert">
          <strong>A brief that you were editing is no longer here.</strong>
          <p>It was removed or merged into another brief. Your text was not saved. Copy what you still need.</p>
          <textarea aria-label="Unsaved text of the removed brief" readOnly value={orphanText}/>
          <button type="button" className="quiet" onClick={() => edits.setState({ [orphan]: undefined })}>Discard text</button>
        </div>}
        {isPlanning ? <DestinationView plan={plan} projectId={discussion.homeProjectId} destination={destination} disabled={disabled}/> : <>
          {conflict && <div role="alert">
            <strong>This brief changed while you were editing.</strong>
            <p>Review the latest text below. Replace latest saves your version. Cancel keeps the latest version.</p>
            <Markdown text={node.document} entryId={null} comments={undefined}/>
          </div>}
          {edit ? <textarea aria-label="Edit brief" value={edit.text} disabled={busy} onChange={event => setEdit({ ...edit, text: event.target.value })}/> : <>
            <small>Brief {rows.indexOf(row) + 1} of {rows.length}</small>
            <h1>{node.title}</h1>
            <Markdown text={node.document} entryId={null} comments={undefined} before={marked === key ? before : undefined}/>
            <div className="plan-box" role="note" aria-label="Where this brief goes">{explainBrief(row, rows, plan, feature)}</div>
            {pages.map(page => <DesignChoice key={page.id} revision={page} label={studio.label(page)} isApproved />)}
            {!run && !!studio.directions.length && <details><summary>Linked mockups · {node.mockups.length}</summary>
              {studio.directions.map(direction => {
                const checked = node.mockups.includes(direction.id);
                return <label key={direction.id}><Checkbox checked={checked} disabled={busy} onChange={() => void save({ ...node, mockups: checked ? node.mockups.filter(key => key !== direction.id) : [...node.mockups, direction.id] })}/>{direction.letter} · {direction.revisions.at(-1)?.title}</label>;
              })}
            </details>}
          </>}
        </>}
      </div></article>
    </div>
    {!edit && <footer>
      {feature && <FeatureMerge feature={feature} rows={rows} disabled={disabled}/>}
      {note && <small>{note}</small>}
      {!feature && <span className="push"/>}
      {isPlanning ? <SubmitButton anywhere disabled={disabled || !destination.canSave} isWorking={destination.saving} workingText="Saving" onClick={() => destination.save()}>Save destination</SubmitButton>
        : !run && !isUnsettled && <SubmitButton className="primary review-handoff" anywhere disabled={!ready || disabled || saving} aria-disabled={!ready || busy} isWorking={!!pending} onClick={approve}>Review handoff</SubmitButton>}
    </footer>}
  </div>;
}
