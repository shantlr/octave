import { inPaneOrder, lanes } from "./lanes.ts";
import type { useCommenting } from "../comments.tsx";
import { LoadContent, useWorkspaceStore } from "../workspace.ts";
import { entriesOf } from "../conversation/selectors.ts";
import { briefLines, emptyBrief, experimentProblem, includedDecisions, isLive, readDocument, resolveAgent, sectionNames, type BriefType, type PassageComment, planProgress, planRows, type Discussion, type Outcome, type Plan } from "@octave/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { Checkbox, Icon } from "../controls.tsx";
import { currentHandoff } from "../handoff/current.ts";
import { DesignChoice } from "../handoff/design-choice.tsx";
import { explainOutcome } from "../handoff/planned-brief.ts";
import { QuestionNotice } from "../handoff/question-notice.tsx";
import { Markdown } from "../markdown.tsx";
import { Select } from "../select.tsx";
import { ResizeHandle } from "../resize-handle.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { useWorkspaceFields } from "../workspace.ts";
import { hasContent } from "../workspace-state.ts";
import { DestinationView, useDestination } from "./destination.tsx";
import { FeatureConflict } from "./feature-conflict.tsx";
import { FeatureMerge } from "./feature-merge.tsx";
import { briefProgress, countBriefs, describeCount } from "./progress.ts";
import { Age, useChanges } from "./changes.tsx";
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
  /** All comments that go with the next message, also those on other texts. */
  waiting: number;
  page: React.RefObject<HTMLDivElement | null>;
  discussion: Discussion;
  plan: Plan;
  control: BriefControl;
  disabled: boolean;
  onClose: () => void;
  onHandoff: (briefId: string) => void;
  onOpenSession: (discussionId: string) => void;
}

export function BriefPlan({ commenting, comments, waiting, page, discussion, plan, control, disabled, onClose, onHandoff, onOpenSession }: Props) {
  const { id } = discussion;
  const workspace = useWorkspaceFields(({ discussions, designs, briefs, briefWork, implementations, features, projects, decisions }) => ({ discussions, designs, briefs, briefWork, implementations, features, projects, decisions }));
  const { briefs, briefWork, implementations, features, decisions } = workspace;
  const feature = features.find((item) => item.id === id);
  const saved = briefs[id]!;
  const rows = inPaneOrder(planRows(plan, id, briefWork.revisions, implementations));
  const { briefId: selected, updateId, edit: firstEdit } = control.view(id);
  const { change } = control;
  const select = (briefId: string) => change(id, { briefId, updateId: undefined });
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
  const noticeId = useId();
  const rail = useRef<HTMLElement>(null);
  const width = useRef(plan.outcomes.some(item => item.type === "experiment") ? 205 : 222);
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
  useEffect(() => {
    if (!firstEdit) return;
    // The agent was faster with the first brief. What the person was writing stays open, with both texts on screen.
    if (firstEdit.text.trim() && firstEdit.text.trim() !== node.document.trim()) setEdit({ text: firstEdit.text, base: "", type: firstEdit.type, original: firstEdit.type });
    change(id, { edit: undefined });
  }, []);
  const { brief, approved: pages, designs: studio, updates, lastRevision, isApproved } = currentHandoff(workspace, discussion, node.id);
  const last = updates.at(-1);
  const lastChange = last && !last.isFirst ? last : undefined;
  const shown = edit ? undefined : updates.find(update => update.id === updateId);
  const changes = useChanges(shown);
  /** An older change shows the text as it was then, and the comments belong to the text of today. */
  const isPast = shown !== undefined && shown !== last;
  // The plan knows one step back where no change is on record: from before each brief had its own, and for a person who goes on with a brief they just began.
  const before = lastChange || last?.author === "agent" ? undefined : plan.history?.[node.id]?.before;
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
  const busy = disabled || saving;
  // A context screen is nothing to build. One that was linked before can still be taken out.
  const linkable = studio.directions.filter(direction => node.mockups.includes(direction.id) || direction.revisions.some(revision => !studio.isContext(revision)));
  const questions = briefLines(brief.openQuestions).length;
  const chosen = includedDecisions({ discussion, decisions, brief });
  const ready = !explainOutcome(row, rows, plan, feature, readDocument(emptyBrief, node.document) && brief) && questions === 0 && !isPlanning;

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

  const layout = lanes(rows.map(row => row.node));
  const { drafts, canMerge } = planProgress(rows);
  const note = isPlanning ? "Implementations start separately through Handoff."
    : feature?.merge?.status === "merged" ? drafts.length ? `${countDrafts(drafts.length)} ${drafts.length === 1 ? "remains" : "remain"} open.` : "All briefs are in main."
    : !run && !brief.goal.trim() ? "Add a goal"
    : !run && (!feature || pages.length) ? `${pages.length} approved mockup${pages.length === 1 ? "" : "s"} included`
    : feature && !canMerge ? `Each brief merges into ${plan.branch}.` : "";
  const count = countBriefs(briefProgress(workspace, id) ?? []);
  const state = isPast ? `As of ${new Date(shown.updatedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`
    : shared ? "Findings shared"
    : !run && isApproved ? `Ready ${lastRevision!.number} · Approved`
    : labelOf(row, feature, findings[rows.indexOf(row)]) + (!run && lastRevision ? `, changed since Ready ${lastRevision.number}` : "");
  const isBlockedByQuestions = !run && !edit && !isPast && !isPlanning && questions > 0 && !!brief.goal.trim();
  function reviewQuestions() {
    const heading = [...page.current?.querySelectorAll<HTMLElement>(".markdown :is(h2, h3)") ?? []].find(item => item.textContent === sectionNames.openQuestions);
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start" });
  }
  return <div ref={root} className="brief-plan">
    <header>
      <strong>{discussion.title}</strong><small>/ Briefs</small><span className="push"/>
      {!isPlanning && <>
        {isPast && <button type="button" className="quiet" onClick={() => change(id, { updateId: undefined })}>Show current</button>}
        {!isPast && !edit && lastChange && <button type="button" className="quiet" aria-pressed={shown !== undefined} onClick={() => change(id, { updateId: shown ? undefined : lastChange.id })}>Changes</button>}
        {!edit && before !== undefined && <button className="quiet" aria-pressed={marked === key} onClick={() => setMarked(marked === key ? undefined : key)}>Changes</button>}
        {edit && <button className="quiet" disabled={busy} onClick={() => setEdit(undefined)}>Cancel</button>}
        {!run && !isPast && <SubmitButton type="button" className="quiet" shortcut={!!edit} disabled={busy} workingText={edit && "Saving"} onClick={() => edit ? save({ ...node, document: edit.text, type: edit.type }) : (change(id, { updateId: undefined }), setEdit({ text: node.document, base: node.document, type, original: type }))}>{conflict ? "Replace latest" : edit ? "Save" : "Edit"}</SubmitButton>}
      </>}
      <button className="quiet" aria-label="Close brief" title="Close brief (Esc)" onClick={onClose}><Icon name="close"/></button>
    </header>
    <div className="plan-body">
      <aside ref={rail} aria-label="Dependency lanes" style={{ width: width.current }}>
        <div className="plan-rail-head">
          <h2>Briefs <span role="img" aria-label={describeCount(count)} title={describeCount(count)}>· {count.done}/{count.total}</span></h2>
          {canPlan && <button type="button" className="plan-destination" disabled={busy || !!edit} aria-pressed={isPlanning} onClick={() => select(destinationPage)}><Icon name="branch"/><span>Plan destination</span></button>}
        </div>
        {rows.map((item, index) => <div key={item.node.id}>
          {item.run?.scope.experiment && <LoadContent discussionId={item.run.discussionId} />}
          {rows.length > 1 && layout[index]!.independent && !layout[index-1]?.independent && <small>Independent</small>}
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
      <div ref={page} onClick={commenting.onClick} onMouseMove={commenting.onMouseMove} key={isPlanning ? destinationPage : node.id} className="brief-page" role="region" aria-label={isPlanning ? "Destination" : "Brief text"} tabIndex={0}><div className="plan-page">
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
          {edit ? <><BriefTypeField value={edit.type} change={type => setEdit({ ...edit, type })} disabled={busy}/><textarea aria-label="Edit brief" autoFocus value={edit.text} disabled={busy} onChange={event => setEdit({ ...edit, text: event.target.value })}/></> : <>
            <small>{rows.length > 1 && `Brief ${rows.indexOf(row) + 1} of ${rows.length} · `}{type === "experiment" ? "Experiment" : "Implementation"} · {state}{!isPast && last && <> · {last.author === "user" ? "Edited by you" : <>Updated <Age time={last.updatedAt}/></>}</>}</small>
            <h1>{node.title}</h1>
            {!isPast ? <Markdown text={node.document} entryId={null} comments={comments} before={marked === key ? before : changes?.status === "loaded" ? changes.before : undefined}/>
              : changes?.status === "loaded" ? <div inert className="brief-past"><Markdown text={changes.text} entryId={null} comments={undefined} before={changes.before}/></div>
              : changes && <p role="alert">This change could not be loaded. Close the brief and try again.</p>}
            {!isPast && !run && chosen.length > 0 && <section aria-label="Decisions" className="brief-decisions">
              <h2>Decisions</h2>
              <ul>{chosen.map(({ id: decisionId, text, rationale }) => <li key={decisionId}>{text}{rationale && ` · ${rationale}`}</li>)}</ul>
            </section>}
            {missing && !run && <p role="alert">{missing}</p>}
            {report && <><h2>Findings</h2><Markdown text={report.text} entryId={report.id} comments={undefined}/></>}
            {(type !== "experiment" || blocked) && <div className="plan-box" role="note" aria-label="Where this brief goes">{explainBrief(row, rows, plan, feature)}</div>}
            {pages.map(page => <DesignChoice key={page.id} revision={page} label={studio.label(page)} isApproved/>)}
            {!run && brief.artifacts.some(({ kind }) => kind === "studio-flow") && <section aria-label="Flows" className="brief-decisions">
              <h2>Flows</h2>
              <ul>{brief.artifacts.filter(({ kind }) => kind === "studio-flow").map(({ id, label }) => <li key={id}>{label}</li>)}</ul>
            </section>}
            {!run && !!linkable.length && <details><summary>Linked mockups · {node.mockups.length}</summary>
              {linkable.map(direction => {
                const checked = node.mockups.includes(direction.id);
                return <label key={direction.id}><Checkbox checked={checked} disabled={busy} onChange={() => void save({ ...node, mockups: checked ? node.mockups.filter(key => key !== direction.id) : [...node.mockups, direction.id] })}/>{direction.letter} · {direction.revisions.at(-1)?.title}</label>;
              })}
            </details>}
          </>}
        </>}
        {commenting.note}
      </div></div>
    </div>
    {feature && !edit && <FeatureConflict feature={feature} rows={rows} pane={root} disabled={disabled} onOpen={onOpenSession}/>}
    {isBlockedByQuestions && <QuestionNotice id={noticeId} count={questions} isInPane onReview={reviewQuestions}/>}
    {!edit && <footer>
      {feature && <FeatureMerge feature={feature} rows={rows} disabled={disabled}/>}
      {type === "experiment" && !isPlanning
        ? run && <small>{shared ? "Findings sent to Discussion" : report ? "Send to Discussion" : "Experiment in progress"}</small>
        : note && <small role="status">{note}</small>}
      {waiting > 0 && !isPlanning && <button type="button" className="quiet pending" title="Go to your message" onClick={() => control.message.current?.focus()}>{waiting} {waiting === 1 ? "comment" : "comments"} in your message</button>}
      {(!feature || type === "experiment") && <span className="push"/>}
      {isPlanning ? <SubmitButton anywhere disabled={disabled || !destination.canSave} isWorking={destination.saving} workingText="Saving" onClick={() => destination.save()}>Save destination</SubmitButton> : <>
        {report && !shared && <SubmitButton className="primary review-handoff" anywhere disabled={busy} isWorking={saving} onClick={submitFindings}>Submit findings</SubmitButton>}
        {!run && !isUnsettled && <SubmitButton className="primary review-handoff" anywhere disabled={!ready || busy} aria-describedby={isBlockedByQuestions ? noticeId : undefined} onClick={() => onHandoff(node.id)}>Review handoff</SubmitButton>}
      </>}
    </footer>}
  </div>;
}
