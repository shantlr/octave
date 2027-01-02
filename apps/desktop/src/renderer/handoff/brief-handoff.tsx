import { Opal } from "../ui/opal.tsx";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { briefLines, emptyBrief, includedDecisions, isFree, mainRef, maxBriefLength, parkInDocument, planRows, readDocument, type AgentSelection, type Discussion } from "@octave/contracts";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { plannedBranch } from "../implementation/launch-branches.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { BriefText } from "./brief-text.tsx";
import { ChangeNotice, useSeenText } from "./change-notice.tsx";
import { currentHandoff } from "./current.ts";
import { parkInPlan } from "./document.ts";
import { MockupNotice, useMockupChoice } from "./mockup-notice.tsx";
import { mockupsOfBrief } from "./mockups.ts";
import { BriefTitle, HandoffModal, RunBar, StartArea } from "./modal.tsx";
import { explainOutcome } from "./planned-brief.ts";
import { QuestionNotice } from "./question-notice.tsx";
import { conflictText, saveDocument, saveFirstBrief } from "./save-document.ts";
import { useApproval } from "./use-approval.ts";
import type { useDraft } from "./use-draft.ts";
import { useLaunch } from "./use-launch.tsx";
import { describeFailure, describeProblem } from "./words.ts";

interface Props {
  discussion: Discussion;
  workspace: WorkspaceData;
  /** Without an ID, the one to go on with. There may be none yet, and then it is written here. */
  briefId?: string | undefined;
  agent: AgentSelection | null;
  /** The way to the first brief. */
  draft?: {
    drafting: ReturnType<typeof useDraft>;
    busy: boolean;
    /** Why an earlier change was not saved. */
    status: string;
  };
  disabled: boolean;
  onOpen: (discussionId: string) => void;
  onClose: () => void;
}

/** Hands off one brief of a discussion, which can be an experiment. It is approved with the start, and not before. */
export function BriefHandoff({ discussion, workspace, briefId: given, agent, draft, disabled, onOpen, onClose }: Props) {
  const { id } = discussion;
  const [briefId, setBriefId] = useState(given);
  const now = currentHandoff(workspace, discussion, briefId);
  // The first one appears while this is open. It stays the same one from then on, also after its start.
  if (!briefId && now.briefId) setBriefId(now.briefId);
  const { plan } = now.saved;
  const feature = workspace.features.find((item) => item.id === id);
  const revisions = workspace.briefWork.revisions.filter((revision) => revision.discussionId === id);
  const rows = plan ? planRows(plan, id, revisions, workspace.implementations) : [];
  const found = rows.find(({ node }) => node.id === now.briefId);
  // The agent can take it out of the plan while this is open. Its words stay on screen with the reason.
  const [last, setLast] = useState<{ row: NonNullable<typeof found>; current: typeof now }>();
  if (found && last?.row.node !== found.node) setLast({ row: found, current: now });
  const row = found ?? last?.row;
  const { designs, approved: pages, brief, markdown, lastRevision, isApproved } = found || !last ? now : last.current;
  const node = row?.node;
  const kind = node?.type ?? "implementation";
  const title = node?.title ?? discussion.title;
  const text = node?.document ?? "";
  const ready = isApproved ? lastRevision : undefined;

  const [edited, edit] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const pen = useRef<HTMLButtonElement>(null);
  /** The text of the brief that the person started from. Undefined once they know that theirs takes the place of another one. */
  const startedFrom = useRef<string>(undefined);
  const editing = edited !== undefined;
  const busy = draft?.busy ?? false;
  const empty = !node || !brief.goal.trim();
  const canImplement = !busy && !editing && (!empty || given !== undefined);

  const isOpen = !!plan && isFree(plan, feature);
  const branch = plan && !isOpen ? plannedBranch(plan, feature) : undefined;
  // Work that builds on other work has to start in the same repository.
  const planned = branch && { ...branch, repositoryId: branch.repositoryId ?? row?.parents.find((parent) => parent && !parent.scope.experiment)?.repositoryId };
  const launch = useLaunch({
    workspace, projectIds: [discussion.homeProjectId, ...discussion.linkedProjectIds], planned, agent, disabled: disabled || saving, isReady: canImplement, onOpen,
    // Several briefs usually meet in main. It is only a suggestion, because not every repository has one.
    suggestedRef: isOpen && plan.outcomes.length > 1 ? mainRef : undefined,
  });
  const { locked, isStarting } = launch;
  const approve = useApproval(id);
  const mockups = useMockupChoice(designs);
  const decisions = includedDecisions({ discussion, decisions: workspace.decisions, brief });
  const offered = node ? mockupsOfBrief(designs, { node, brief, decisions, rows }) : [];
  const wordsOf = (document: string) => JSON.stringify([kind, title, document, decisions.map(({ text, rationale }) => [text, rationale])]);
  const seen = useSeenText(wordsOf(text), busy || (empty && given === undefined));
  const openQuestions = briefLines(brief.openQuestions).length;

  const noticeId = useId();
  const questions = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  async function park(question: string) {
    if (!plan || !node) return;
    setSaving(true);
    const isParked = await parkInPlan(id, { ...now.saved, plan }, node.id, question);
    if (isParked) seen.expect(wordsOf(parkInDocument(text, question)));
    setProblem(isParked ? "" : "The question could not be parked. Review the current brief and try again.");
    setSaving(false);
  }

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
  const save = async () => {
    if (edited === undefined || !edited.trim() || locked) return;
    setProblem("");
    if (startedFrom.current !== undefined && startedFrom.current !== text) {
      startedFrom.current = undefined;
      return setProblem(conflictText);
    }
    setSaving(true);
    const result = plan && node
      ? await saveDocument(id, { ...now.saved, plan }, node, edited)
      : await saveFirstBrief({ discussionId: id, saved: workspace.briefs[id], revisions, title: discussion.title, type: "implementation", text: edited, mockups: [...new Set(pages.map(({ directionId }) => directionId))] });
    setSaving(false);
    if (result.status === "saved") {
      // The person has just written it, also where it takes the place of a change by the agent.
      seen.write(wordsOf(result.document));
      return cancel();
    }
    if (result.status === "conflict") startedFrom.current = undefined;
    setProblem(result.status === "conflict" ? conflictText : result.problem);
  };

  const isGone = row !== undefined && !found;
  const reason = disabled ? "Octave stopped working. Quit and start it again."
    : isGone ? "This brief is no longer part of the plan."
    : row && plan ? explainOutcome(row, rows, plan, feature, readDocument(emptyBrief, text) && brief) : undefined;
  const blocked = reason ? { text: reason }
    : openQuestions > 0 ? { text: problem, noticeId }
    : seen.hasChanged ? { noticeId }
    : mockups.isPending ? { text: "Saving the mockup approval…" }
    : saving ? { text: "" } : undefined;

  const { drafting, status } = draft ?? {};
  const { latest } = now;
  const draftProblem = drafting?.inspected?.problem;
  const message = status || (empty && !canImplement && (drafting?.problem || (!busy && (
    draftProblem ? describeProblem(draftProblem) : latest?.failure ? describeFailure(latest.failure) :
    latest?.proposal ? "Review the draft in Decisions & brief history. Nothing was changed by it." : "Generate a brief from this discussion or use the pen to write one."
  ))));

  return <HandoffModal kind={kind} isChanged={editing || launch.setup.changed} onClose={() => {
    if (editing) cancel();
    else if (!isStarting) onClose();
  }} tools={!busy && !editing && !isGone && !row?.run && <button ref={pen} className="quiet" title="Edit brief" aria-label="Edit brief" disabled={locked} onClick={() => {
    startedFrom.current = text;
    edit(text);
  }}><Icon name="pen" /></button>}>
    {editing && <nav><Icon name="sparkle" />Editing draft</nav>}
    <article data-free={!canImplement || undefined} tabIndex={canImplement ? 0 : undefined} aria-label="Brief">
      <BriefTitle title={title} ready={canImplement ? ready : undefined} />
      <div className="brief-body">
        <Opal waiting={busy} label="Generating brief" />
        {busy ? null : editing ? <textarea autoFocus aria-label="Brief" readOnly={saving} maxLength={maxBriefLength} value={edited} onChange={(event) => edit(event.target.value)} />
          : <BriefText brief={brief} decisions={decisions} questions={questions} disabled={locked || isGone} isParking={saving} onPark={park} after={() => checkButton.current ?? (button.current?.disabled ? pen.current : button.current)} />}
      </div>
      {!editing && message && <p role="status">{message}</p>}
    </article>
    {canImplement ? <>
      <MockupNotice designs={designs} mockups={offered} disabled={locked} choice={mockups} />
      <StartArea workspace={workspace} launch={launch} kind={kind} title={title} ready={ready} isBriefOnly={offered.length > 0 && pages.length === 0} blocked={blocked} button={button}
        onStart={() => launch.start(() => approve(brief, markdown, pages, ready))}
        notice={reason ? undefined : openQuestions > 0 ? <QuestionNotice id={noticeId} count={openQuestions} onReview={() => {
          questions.current?.focus({ preventScroll: true });
          questions.current?.scrollIntoView({ block: "start" });
        }} /> : seen.hasChanged && <ChangeNotice id={noticeId} button={checkButton} next={button} onConfirm={seen.confirm} />} />
    </> : <footer>
      <p className="problem" role="alert">{problem}</p>
      {editing ? <div className="bar"><small>Esc to cancel</small><button className="quiet" onClick={cancel}>Cancel</button>
        <SubmitButton disabled={locked || !edited.trim()} isWorking={saving} workingText="Saving" onClick={save}>Save changes</SubmitButton></div>
      : drafting && <RunBar workspace={workspace} launch={launch} onModel={(selection) => !busy && drafting.choose(selection)}>
        {busy ? <><small>Drafting…</small><Button className="quiet" isWorking={latest?.status === "stopping"} disabled={drafting.isStarting} onClick={drafting.stop}>Stop</Button></>
          : <SubmitButton disabled={locked || !drafting.inspected || !!draftProblem} onClick={drafting.start}>Generate handoff</SubmitButton>}
      </RunBar>}
    </footer>}
  </HandoffModal>;
}
