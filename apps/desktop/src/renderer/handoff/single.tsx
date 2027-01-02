import { Opal } from "../ui/opal.tsx";
import type { WorkspaceData } from "../workspace-state.ts";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { briefLines, documentText, includedDecisions, type AgentSelection, type Brief, type BriefDraft, type BriefRevision, type Discussion } from "@octave/contracts";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { BriefText } from "./brief-text.tsx";
import { ChangeNotice, useSeenText } from "./change-notice.tsx";
import { MockupNotice, useMockupChoice } from "./mockup-notice.tsx";
import { mockupsOfDiscussion } from "./mockups.ts";
import { BriefTitle, HandoffModal, RunBar, StartArea } from "./modal.tsx";
import type { Designs } from "../studio/studio-state.ts";
import { parkQuestion } from "./document.ts";
import { QuestionNotice } from "./question-notice.tsx";
import { conflictText, saveDocument } from "./save-document.ts";
import { useApproval } from "./use-approval.ts";
import type { useDraft } from "./use-draft.ts";
import { useLaunch } from "./use-launch.tsx";
import { describeFailure, describeProblem } from "./words.ts";

interface Props {
  discussion: Discussion;
  workspace: WorkspaceData;
  brief: Brief;
  /** The brief as an approval would freeze it. */
  markdown: string;
  agent: AgentSelection | null;
  designs: Designs;
  latest: BriefDraft | undefined;
  /** The last approved version, while nothing has changed since. */
  ready: BriefRevision | undefined;
  drafting: ReturnType<typeof useDraft>;
  busy: boolean;
  disabled: boolean;
  /** Why an earlier change was not saved. */
  status: string;
  onBrief: (brief: Brief) => void;
  onOpen: (id: string) => void;
  onClose: () => void;
}

/** Hands off the one brief of a discussion. It can also be drafted and edited here. */
export function SingleHandoff({ discussion, workspace, brief, markdown, agent, designs, latest, ready, drafting, busy, disabled, status, onBrief, onOpen, onClose }: Props) {
  const [problem, setProblem] = useState("");
  const [text, edit] = useState<string>();
  const pen = useRef<HTMLButtonElement>(null);
  /** The brief that the text started from. */
  const startedFrom = useRef(0);
  const [saving, setSaving] = useState(false);
  const editing = text !== undefined;
  const empty = !brief.goal.trim();
  const canImplement = !busy && !editing && !empty;
  const mockups = useMockupChoice(designs);
  const launch = useLaunch({ workspace, projectIds: [discussion.homeProjectId, ...discussion.linkedProjectIds], agent, disabled: disabled || saving, isReady: canImplement, onOpen });
  const { locked, isStarting } = launch;
  const approve = useApproval(discussion.id);
  const decisions = includedDecisions({ discussion, decisions: workspace.decisions, brief });
  const wordsOf = (brief: Brief) => JSON.stringify([discussion.title, documentText(brief), decisions.map(({ text, rationale }) => [text, rationale])]);
  const seen = useSeenText(wordsOf(brief), busy || empty);
  const offered = mockupsOfDiscussion(designs, brief, decisions);
  const openQuestions = briefLines(brief.openQuestions).length;

  const draftProblem = drafting.inspected?.problem;
  const message = drafting.problem || (!busy && (
    draftProblem ? describeProblem(draftProblem) : latest?.failure ? describeFailure(latest.failure) :
    latest?.proposal ? "Review the draft in Decisions & brief history. Your saved text is unchanged." : "Generate a brief from this discussion or use the pen to write one."
  ));

  const noticeId = useId();
  const questions = useRef<HTMLHeadingElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  async function park(question: string) {
    setSaving(true);
    const next = await parkQuestion(discussion.id, brief, question);
    if (next) {
      seen.expect(wordsOf(next));
      onBrief(next);
    }
    setProblem(next ? "" : "The question could not be parked. Review the current brief and try again.");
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
    if (!editing || !text.trim() || locked) return;
    setProblem("");
    setSaving(true);
    const result = await saveDocument(discussion.id, brief, text, startedFrom.current);
    setSaving(false);
    if (result.status === "saved") {
      // The person has just written it, also where it takes the place of a change by the agent.
      seen.write(wordsOf(result.brief));
      onBrief(result.brief);
      return cancel();
    }
    if (result.status === "conflict") startedFrom.current = result.agentVersion;
    setProblem(result.status === "conflict" ? conflictText : result.problem);
  };

  const blocked = disabled ? { text: "Octave stopped working. Quit and start it again." }
    : openQuestions > 0 ? { text: problem, noticeId }
    : seen.hasChanged ? { noticeId }
    : mockups.isPending ? { text: "Saving the mockup approval…" }
    : saving ? { text: "" } : undefined;

  return <HandoffModal kind="implementation" isChanged={editing || launch.setup.changed} onClose={() => {
    if (editing) cancel();
    else if (!isStarting) onClose();
  }} tools={!busy && !editing && <button ref={pen} className="quiet" title="Edit brief" aria-label="Edit brief" disabled={locked} onClick={() => {
    startedFrom.current = brief.agentVersion;
    edit(documentText(brief));
  }}><Icon name="pen" /></button>}>
    {editing && <nav><Icon name="sparkle" />Editing draft</nav>}
    <article data-free={!canImplement || undefined} tabIndex={canImplement ? 0 : undefined} aria-label="Brief">
      <BriefTitle title={discussion.title} ready={canImplement ? ready : undefined} />
      <div className="brief-body">
        <Opal waiting={busy} label="Generating brief" />
        {busy ? null : editing ? <textarea autoFocus aria-label="Brief" readOnly={saving} value={text} onChange={(event) => edit(event.target.value)} />
          : <BriefText brief={brief} decisions={decisions} questions={questions} disabled={locked} isParking={saving} onPark={park} after={() => checkButton.current ?? (submitButton.current?.disabled ? pen.current : submitButton.current)} />}
      </div>
      {!editing && (status || (empty && message)) && <p role="status">{status || message}</p>}
    </article>
    {canImplement ? <>
      <MockupNotice designs={designs} mockups={offered} disabled={locked} choice={mockups} />
      <StartArea workspace={workspace} launch={launch} kind="implementation" title={discussion.title} ready={ready} isBriefOnly={offered.length > 0 && !offered.some(({ isIncluded }) => isIncluded)} blocked={blocked} button={submitButton}
        onStart={() => launch.start(() => approve(brief, markdown, designs.approved, ready))}
        notice={openQuestions > 0 ? <QuestionNotice id={noticeId} count={openQuestions} onReview={() => {
          questions.current?.focus({ preventScroll: true });
          questions.current?.scrollIntoView({ block: "start" });
        }} /> : seen.hasChanged && <ChangeNotice id={noticeId} button={checkButton} next={submitButton} onConfirm={seen.confirm} />} />
    </> : <footer>
      <p className="problem" role="alert">{problem}</p>
      {editing ? <div className="bar"><small>Esc to cancel</small><button className="quiet" onClick={cancel}>Cancel</button>
        <SubmitButton disabled={locked || !text.trim()} isWorking={saving} workingText="Saving" onClick={save}>Save changes</SubmitButton></div>
      : <RunBar workspace={workspace} launch={launch} onModel={(selection) => !busy && drafting.choose(selection)}>
        {busy ? <><small>Drafting…</small><Button className="quiet" isWorking={latest?.status === "stopping"} disabled={drafting.isStarting} onClick={drafting.stop}>Stop</Button></>
          : <SubmitButton disabled={locked || !drafting.inspected || !!draftProblem} onClick={drafting.start}>Generate handoff</SubmitButton>}
      </RunBar>}
    </footer>}
  </HandoffModal>;
}
