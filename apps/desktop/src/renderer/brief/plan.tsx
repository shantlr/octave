import { inPaneOrder, lanes } from "./lanes.ts";
import type { useCommenting } from "../comments.tsx";
import { LoadContent, useWorkspaceStore } from "../workspace.ts";
import { entriesOf } from "../conversation/selectors.ts";
import { experimentProblem, isLive, resolveAgent, type BriefType, type PassageComment, designReference, emptyBrief, planProgress, planRows, readDocument, renderBrief, type BriefRevision, type Discussion, type Outcome, type Plan } from "@octave/contracts";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { Checkbox, Icon } from "../controls.tsx";
import { DesignChoice } from "../handoff/design-choice.tsx";
import { Markdown } from "../markdown.tsx";
import { Select } from "../select.tsx";
import { ResizeHandle } from "../resize-handle.tsx";
import { designsOf } from "../studio/studio-state.ts";
import { SubmitButton } from "../ui/submit-button.tsx";
import { useWorkspaceFields } from "../workspace.ts";
import { hasContent } from "../workspace-state.ts";
import { DestinationView, useDestination } from "./destination.tsx";
import { FeatureConflict } from "./feature-conflict.tsx";
import { FeatureMerge } from "./feature-merge.tsx";
import { countDrafts, explainBrief, findingsOf, isShared, labelOf, needsDestination } from "./plan-words.ts";
import type { BriefControl } from "./use-brief.ts";
import "./plan.css";

export function BriefTypeField({ value, change, disabled }: { value: BriefType; change: (type: BriefType) => void; disabled: boolean }) {
  return <div className="brief-type">
    <Select label="Brief type" value={value} disabled={disabled} onChange={next => change(next as BriefType)}
      options={[{ value: "implementation", label: "Implementation" }, { value: "experiment", label: "Experiment" }]}/>
  </div>;
}

interface Edit { text: string; base: string; type: BriefType; original: BriefType }
const edits = create<Record<string, Edit | undefined>>(() => ({}));
/** Shown instead of a brief: the destination of all of them. */
const destinationPage = "/destination";

interface Props {
  commenting: ReturnType<typeof useCommenting>;
  comments: PassageComment[];
  page: React.RefObject<HTMLDivElement | null>;
  discussion: Discussion;
  plan: Plan;
  control: BriefControl;
  disabled: boolean;
  onClose: () => void;
  onImplement: (revision: BriefRevision) => void;
  onOpenSession: (discussionId: string) => void;
}

export function BriefPlan({ commenting, comments, page, discussion, plan, control, disabled, onClose, onImplement, onOpenSession }: Props) {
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
  const root = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const width = useRef(plan.outcomes.some(item => item.type === "experiment") ? 205 : 270);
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
  const type = node.type ?? "implementation";
  const conflict = edit && (edit.base !== node.document || edit.original !== type);
  const missing = type === "experiment" && experimentProblem(node.document);
  const experiment = run?.scope.experiment;
  const reports = useWorkspaceStore(useShallow(state => rows.map(({ run }) => {
    if (!run?.scope.experiment || !hasContent(state.workspace, run.discussionId) || state.runs.some(item => item.discussionId === run.discussionId && isLive(item.status))) return undefined;
    return entriesOf(run.discussionId)(state).findLast(entry => entry.role === "agent" && entry.text.trim());
  })));
  const report = reports[rows.indexOf(row)];
  const findings = useWorkspaceStore(useShallow(state => rows.map((item, index) => findingsOf(item, {
    report: reports[index]?.text,
    isLive: state.runs.some(({ discussionId, status }) => discussionId === item.run?.discussionId && isLive(status)),
    isLoaded: !item.run || hasContent(state.workspace, item.run.discussionId),
  }))));
  const shared = findings[rows.indexOf(row)] === "shared";
  function discussionAgent() {
    const { workspace } = useWorkspaceStore.getState();
    const project = workspace?.projects.find(item => item.id === discussion.homeProjectId);
    return workspace && project && resolveAgent(workspace, project, discussion);
  }
  // The sidebar can show another brief while one is being saved.
  const [problem, setProblem] = useState<{ key: string; text: string }>();
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<string>();
  const busy = disabled || saving || !!pending;
  const studio = designsOf(designs, id);
  const pages = studio.approved.filter(page => node.mockups.includes(page.directionId));
  const brief = readDocument({ ...emptyBrief, agentVersion: saved.agentVersion, excludedDecisionIds: decisions.filter(d => d.discussionId === id).map(d => d.id),
    artifacts: [{ id: node.id, label: node.title, kind: "outcome", revision: null }, ...pages.map(page => designReference(page, studio.label(page)))] }, node.document);
  const ready = !missing && brief?.goal.trim() && !brief.openQuestions.trim() && !blocked && !run && !isUnsettled && !isPlanning && feature?.merge?.status !== "merging";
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

  async function submitFindings() {
    if (busy || !run || !experiment || !report || shared) return;
    setSaving(true);
    setProblem(undefined);
    const result = await window.octave.implementations.experiment({
      implementationId: run.id, action: "share", revision: String(experiment.revision),
      text: "", entryId: report.id, selection: discussionAgent() ?? run.agent,
    }).catch(() => undefined);
    setSaving(false);
    if (result?.status !== "saved") setProblem({ key, text: "Could not submit findings. Check both sessions are open and idle, then retry." });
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
  return <div ref={root} className="brief-plan">
    <header>
      <strong>{discussion.title}</strong><small>/ Briefs</small><span className="push"/>
      {!isPlanning && <>
        {!edit && before !== undefined && <button className="quiet" aria-pressed={marked === key} onClick={() => setMarked(marked === key ? undefined : key)}>Changes</button>}
        {edit && <button className="quiet" disabled={busy} onClick={() => setEdit(undefined)}>Cancel</button>}
        {!run && <SubmitButton type="button" className="quiet" shortcut={!!edit} disabled={busy} workingText={edit && "Saving"} onClick={() => edit ? save({ ...node, document: edit.text, type: edit.type }) : setEdit({ text: node.document, base: node.document, type, original: type })}>{conflict ? "Replace latest" : edit ? "Save" : "Edit"}</SubmitButton>}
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
          {item.run?.scope.experiment && <LoadContent discussionId={item.run.discussionId} />}
          {layout[index]!.independent && !layout[index-1]?.independent && <small>Independent</small>}
          <button type="button" className="plan-row" disabled={busy || !!edit} data-state={findings[index] === "shared" ? "done" : item.status} title={item.node.title + (item.node.requires.length ? " · After " + item.node.requires.map(key => rows.find(r => r.node.id === key)?.node.title).join(", ") : "")} aria-pressed={!isPlanning && item === row} onClick={() => { select(item.node.id); setProblem(undefined); }}>
            <svg aria-hidden="true">
              <svg className="dependency-lines" width="100%" height="100%" viewBox="0 0 42 68" preserveAspectRatio="none">
                {layout[index]!.paths.map((path, i) => <path key={i} d={path} />)}
              </svg>
              {item.node.type === "experiment" ? <svg x={layout[index]!.center - 8} y="50%" width="16" height="16" transform="translate(0 -8)">
                <Icon name="experiment"/>
              </svg> : <circle cx={layout[index]!.center} cy="50%" r="5" />}
            </svg>
            <span>{item.node.title}<small>{labelOf(item, feature, findings[index])}</small></span>
          </button>
        </div>)}
      </aside>
      <ResizeHandle className="divider" label="Resize dependency lanes" width={width} pane={rail} limits={{ min: 120, max: 360 }} side="left" room={() => {
        // Start from the visible list width when its 40% CSS cap applies.
        const available = rail.current?.parentElement?.clientWidth ?? 600;
        return Math.min(Math.round(available * 0.4), available - 220);
      }} />
      <div ref={page} onClick={commenting.onClick} onMouseMove={commenting.onMouseMove} key={isPlanning ? destinationPage : node.id} className="brief-page"><div className="plan-page">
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
          {edit ? <><BriefTypeField value={edit.type} change={type => setEdit({ ...edit, type })} disabled={busy}/><textarea aria-label="Edit brief" value={edit.text} disabled={busy} onChange={event => setEdit({ ...edit, text: event.target.value })}/></> : <>
            <small>Brief {rows.indexOf(row) + 1} of {rows.length} · {type === "experiment" ? "Experiment" : "Implementation"} · {shared ? "Findings shared" : labelOf(row, feature, findings[rows.indexOf(row)])}</small>
            <h1>{node.title}</h1>
            <Markdown text={node.document} entryId={null} comments={comments} before={marked === key ? before : undefined}/>
            {missing && !run && <p role="alert">{missing}</p>}
            {report && <><h2>Findings</h2><Markdown text={report.text} entryId={report.id} comments={undefined}/></>}
            {(type !== "experiment" || blocked) && <div className="plan-box" role="note" aria-label="Where this brief goes">{explainBrief(row, rows, plan, feature)}</div>}
            {pages.map(page => <DesignChoice key={page.id} revision={page} label={studio.label(page)} isApproved />)}
            {!run && !!studio.directions.length && <details><summary>Linked mockups · {node.mockups.length}</summary>
              {studio.directions.map(direction => {
                const checked = node.mockups.includes(direction.id);
                return <label key={direction.id}><Checkbox checked={checked} disabled={busy} onChange={() => void save({ ...node, mockups: checked ? node.mockups.filter(key => key !== direction.id) : [...node.mockups, direction.id] })}/>{direction.letter} · {direction.revisions.at(-1)?.title}</label>;
              })}
            </details>}
          </>}
        </>}
      </div></div>
    </div>
    {feature && !edit && <FeatureConflict feature={feature} rows={rows} pane={root} disabled={disabled} onOpen={onOpenSession}/>}
    {!edit && <footer>
      {feature && <FeatureMerge feature={feature} rows={rows} disabled={disabled}/>}
      {type === "experiment" && !isPlanning
        ? run && <small>{shared ? "Findings sent to Discussion" : report ? "Send to Discussion" : "Experiment in progress"}</small>
        : note && <small>{note}</small>}
      {(!feature || type === "experiment") && <span className="push"/>}
      {isPlanning ? <SubmitButton anywhere disabled={disabled || !destination.canSave} isWorking={destination.saving} workingText="Saving" onClick={() => destination.save()}>Save destination</SubmitButton> : <>
        {report && !shared && <SubmitButton className="primary review-handoff" anywhere disabled={busy} isWorking={saving} onClick={submitFindings}>Submit findings</SubmitButton>}
        {!run && !isUnsettled && <SubmitButton className="primary review-handoff" anywhere disabled={!ready || disabled || saving} aria-disabled={!ready || busy} isWorking={!!pending} onClick={approve}>Review handoff</SubmitButton>}
      </>}
    </footer>}
  </div>;
}
