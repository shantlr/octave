import type { WorkspaceData } from "../workspace-state.ts";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { branchNameOf, briefLines, documentText, findSelectionProblem, includedDecisions, type AgentSelection, type Brief, type BriefDraft, type BriefRevision, type Discussion } from "@octave/contracts";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Dialog, Icon } from "../controls.tsx";
import { LaunchDialog } from "../implementation/launch-dialog.tsx";
import { useLaunchRepository } from "../implementation/launch-repository.tsx";
import { explainLaunch } from "../implementation/words.ts";
import { Markdown } from "../markdown.tsx";
import { DesignChoice } from "./design-choice.tsx";
import { MockupNotice, useMockupChoice } from "./mockup-notice.tsx";
import { designsToOffer, summaryOf } from "./mockups.ts";
import { useSetupOffer } from "../implementation/setup-offer.tsx";
import { useLaunchRunner } from "../runner-choice.tsx";
import type { Designs } from "../studio/studio-state.ts";
import { lists, parkQuestion } from "./document.ts";
import { QuestionNotice } from "./question-notice.tsx";
import { conflictText, saveDocument } from "./save-document.ts";
import { Settings } from "./settings.tsx";
import type { useDraft } from "./use-draft.ts";
import { describeFailure, describeProblem, sectionNames } from "./words.ts";
import "./compact.css";

interface Props {
  discussion: Discussion;
  workspace: WorkspaceData;
  brief: Brief;
  agent: AgentSelection | null;
  designs: Designs;
  latest: BriefDraft | undefined;
  ready: BriefRevision | undefined;
  drafting: ReturnType<typeof useDraft>;
  busy: boolean;
  disabled: boolean;
  pending: boolean;
  status: string;
  onApprove: (after: (revision: BriefRevision) => void) => Promise<void>;
  onBrief: (brief: Brief) => void;
  onOpen: (id: string) => void;
  onClose: () => void;
}

export function CompactHandoff({ discussion, workspace, brief, agent, designs, latest, ready, drafting, busy, pending, disabled, status, onApprove, onBrief, onOpen, onClose }: Props) {
  const projectIds = [discussion.homeProjectId, ...discussion.linkedProjectIds];
  const { repository, branch, base, launch, refreshing } = useLaunchRepository(workspace, projectIds);
  const project = workspace.projects.find(({ id }) => id === (repository?.projectId ?? discussion.homeProjectId));
  useEffect(() => void window.octave.refreshCatalog().catch(() => {}), []);
  const [selection, choose] = useState(agent);
  const [permissionChoice, setPermissions] = useState<{ projectId: string; auto: boolean }>();
  const permissions = permissionChoice && permissionChoice.projectId === project?.id ? permissionChoice.auto : undefined;
  const [setup, setSetup] = useState<BriefRevision>();
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState("");
  const [launchId] = useState(() => `launch-${crypto.randomUUID()}`);
  const [text, edit] = useState<string>();
  const pen = useRef<HTMLButtonElement>(null);
  /** The brief that the text started from. */
  const startedFrom = useRef(0);
  const [saving, setSaving] = useState(false);
  const editing = text !== undefined;
  const empty = !brief.goal.trim();
  const mockups = useMockupChoice(designs);
  const locked = starting || pending || saving || disabled;
  const runner = useLaunchRunner(workspace, project?.id ?? discussion.homeProjectId, "implementation", locked, { compact: true });
  /** A draft does not run there, so the runner matters only for an implementation. */
  const canImplement = !busy && !editing && !empty;
  const setupOffer = useSetupOffer(repository?.id, canImplement && runner.runner !== "local" && base !== undefined && project?.setupCommand === undefined && !base.setupCommand, locked);
  const decisions = includedDecisions({ discussion, decisions: workspace.decisions, brief });
  const { approved } = designs;
  const openQuestions = briefLines(brief.openQuestions).length;
  // Without mockups, and before there is a brief that could leave one behind, there is nothing to say.
  const canTellMockups = canImplement && designs.screens.length > 0;
  const offer = designsToOffer(designs, brief, decisions);
  const isNoticeShown = canTellMockups && (approved.length === 0 || approved.some(({ id }) => mockups.chosen.includes(id)));
  const listed = isNoticeShown ? approved.filter((page) => !offer.revisions.includes(page)) : approved;
  const repositoryName = repository && branch ? repository.name + " / " + branchNameOf(branch.ref) : "";
  const configure = !launch || !selection || findSelectionProblem(workspace.catalog, selection);
  const draftProblem = drafting.inspected?.problem;
  const message = problem || status || (empty && drafting.problem) || (!busy && empty && !editing && (
    draftProblem ? describeProblem(draftProblem) : latest?.failure ? describeFailure(latest.failure) :
    latest?.proposal ? "Review the draft in Decisions & brief history. Your saved text is unchanged." : "Generate a brief from this discussion or use the pen to write one."
  ));
  const cannotSubmit = busy || locked || mockups.isPending || (editing ? !text.trim() : empty ? !drafting.inspected || !!draftProblem : refreshing || openQuestions > 0 || !!runner.problem);
  const isBlockedByQuestions = canImplement && openQuestions > 0;

  const noticeId = useId();
  const runnerNoteId = useId();
  const questions = useRef<HTMLHeadingElement>(null);
  const questionList = useRef<HTMLUListElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const review = () => {
    questions.current?.focus({ preventScroll: true });
    questions.current?.scrollIntoView({ block: "start" });
  };

  /** Where the question stood that is being parked. */
  const parkedAt = useRef<number>(undefined);
  async function park(question: string, index: number) {
    parkedAt.current = index;
    setSaving(true);
    const next = await parkQuestion(discussion.id, brief, question);
    if (next) onBrief(next);
    setProblem(next ? "" : "The question could not be parked. Review the current brief and try again.");
    setSaving(false);
  }

  // The button of a parked question takes the focus with it. The keyboard goes on from the next question, or from the approval after the last one.
  useLayoutEffect(() => {
    const index = parkedAt.current;
    if (saving || index === undefined) return;
    parkedAt.current = undefined;
    if (document.activeElement !== document.body) return;
    const left = questionList.current?.querySelectorAll("button") ?? [];
    const next = left[Math.min(index, left.length - 1)] ?? submitButton.current;
    (next?.disabled ? pen.current : next)?.focus();
  }, [saving]);

  // The text field takes the focus with it. The keyboard goes on from the pen.
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) pen.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const cancel = () => {
    edit(undefined);
    setProblem("");
  };
  const submit = () => {
    if (cannotSubmit) return undefined;
    setProblem("");
    if (editing) {
      setSaving(true);
      return saveDocument(discussion.id, brief, text, startedFrom.current).then((result) => {
        setSaving(false);
        if (result.status === "saved") {
          onBrief(result.brief);
          return cancel();
        }
        if (result.status === "conflict") startedFrom.current = result.agentVersion;
        setProblem(result.status === "conflict" ? conflictText : result.problem);
      });
    } else if (empty) {
      return drafting.start();
    } else {
      return onApprove(async (revision) => {
        if (!launch || !selection || configure) return setSetup(revision);
        setStarting(true);
        const result = await window.octave.implementations.launch({
          launchId, source: { type: "brief", revisionId: revision.id }, ...launch, selection, runner: runner.runner,
          ...(permissions !== undefined && { autoPermissions: permissions }), setupCommand: base?.setupCommand || setupOffer.command,
        }).catch(() => undefined);
        if (result?.status === "accepted") return onOpen(result.discussionId);
        setStarting(false);
        setProblem(explainLaunch(result));
      });
    }
  };

  if (setup) return <LaunchDialog intent={{ type: "brief", revision: setup, projectIds }} agent={selection} workspace={workspace} disabled={disabled} onLaunched={onOpen} onClose={onClose} initialPermissions={permissionChoice} initialRunner={runner.chosen} />;

  return <Dialog label="Handoff" className="compact-brief" isChanged={editing} onClose={() => {
    if (editing) cancel();
    else if (!pending && !starting) onClose();
  }} pickers>
    <header>
      <strong>Handoff</strong>
      {repositoryName && <small title={"New worktree from " + repositoryName}><Icon name="repository" />{repositoryName}</small>}
      {!busy && !editing && <button ref={pen} className="quiet" title="Edit brief" aria-label="Edit brief" disabled={locked} onClick={() => {
        startedFrom.current = brief.agentVersion;
        edit(documentText(brief));
      }}><Icon name="pen" /></button>}
    </header>
    {editing && <nav><Icon name="sparkle" />Editing draft</nav>}
    <article>
      <h1>{discussion.title}</h1>
      {busy ? <div className="loading-brief" role="status" aria-label="Generating brief">
        {[97,58,29,73,61,68,51,21,44].map((width, i) => <i key={width} className={i === 2 || i === 7 ? "heading" : i > 2 && i < 7 ? "point" : ""} style={{width: width+"%"}} />)}
      </div> : editing ? <textarea autoFocus aria-label="Brief" readOnly={saving} value={text} onChange={(event) => edit(event.target.value)} /> :
      <div aria-label="Brief preview">
        <Markdown text={brief.goal} entryId={null} comments={undefined} />
        {lists.map((key) => briefLines(brief[key]).length > 0 && <Fragment key={key}>
          {key === "openQuestions" ? <h2 ref={questions} tabIndex={-1}>{sectionNames[key]}</h2> : <h2>{sectionNames[key]}</h2>}
          <ul ref={key === "openQuestions" ? questionList : undefined}>{briefLines(brief[key]).map((line, i) => <li key={i}>{line}
            {key === "openQuestions" && <Button className="quiet" disabled={locked} onClick={() => park(line, i)}>Park for later</Button>}
          </li>)}</ul>
        </Fragment>)}
      </div>}
      {!busy && decisions.length > 0 && <><h2>Decisions</h2><ul>{decisions.map(({ id, text, rationale }) => <li key={id}>{text}{rationale && " · " + rationale}</li>)}</ul></>}
      {message && <p role="status">{message}</p>}
      {isNoticeShown && <MockupNotice designs={designs} {...offer} disabled={locked} choice={mockups} />}
      {listed.map(revision => <DesignChoice key={revision.id} revision={revision} label={designs.label(revision)} inline />)}
      {brief.artifacts.filter(a => a.kind === "studio-flow").map(a => <p className="handoff-flow" key={a.id}>{a.label}</p>)}
    </article>
    {isBlockedByQuestions && <QuestionNotice id={noticeId} count={openQuestions} onReview={review} />}
    <footer>
      {!editing && <fieldset><Settings catalog={workspace.catalog} pins={workspace.pinnedModels} agent={selection} disabled={locked} choose={(value) => {
        choose(value);
        if (empty && !busy) drafting.choose(value);
      }} auto={permissions ?? !!project?.autoPermissions} permissions={(auto) => project && setPermissions({ projectId: project.id, auto })}>{runner.picker}</Settings></fieldset>}
      {canImplement && (runner.problem || runner.note) && <p id={runnerNoteId} className="runner-note" role={runner.problem ? "alert" : "status"}>{runner.problem || runner.note}</p>}
      {setupOffer.field}
      {busy ? <><small>Drafting…</small><Button className="quiet" isWorking={latest?.status === "stopping"} disabled={drafting.isStarting} onClick={drafting.stop}>Stop</Button></> : <>
        {canTellMockups && <small className="handoff-summary" role="status" aria-label="Goes to Implementation">{summaryOf(approved.length)}</small>}
        {editing && <><small>Esc to cancel</small><button className="quiet" onClick={cancel}>Cancel</button></>}
        <SubmitButton ref={submitButton} title={!editing && !empty ? `Implement “${discussion.title}”` : undefined} aria-describedby={isBlockedByQuestions ? noticeId : canImplement && runner.problem ? runnerNoteId : undefined} disabled={cannotSubmit} isWorking={starting || pending} workingText={editing ? "Saving" : empty ? undefined : "Starting"} onClick={submit}>
          {editing ? "Save changes" : empty ? "Generate handoff" : configure && !ready ? "Approve & configure" : canTellMockups && approved.length === 0 ? "Start with brief only" : ready ? "Start implementation" : "Approve & start"}
        </SubmitButton>
      </>}
    </footer>
  </Dialog>;
}
