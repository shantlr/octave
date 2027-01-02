import { briefLines, parkInDocument, planRows, type AgentSelection, type Discussion, type Plan } from "@octave/contracts";
import { useId, useRef, useState } from "react";
import { plannedBranch } from "../implementation/launch-branches.ts";
import { designsOf } from "../studio/studio-state.ts";
import type { WorkspaceData } from "../workspace-state.ts";
import { BriefText } from "./brief-text.tsx";
import { ChangeNotice, useSeenText } from "./change-notice.tsx";
import { parkInPlan } from "./document.ts";
import { MockupNotice, useMockupChoice } from "./mockup-notice.tsx";
import { mockupsOfOutcome } from "./mockups.ts";
import { BriefTitle, HandoffModal, StartArea } from "./modal.tsx";
import { explainOutcome, plannedBrief, readyOutcome } from "./planned-brief.ts";
import { QuestionNotice } from "./question-notice.tsx";
import { useApproval } from "./use-approval.ts";
import { useLaunch } from "./use-launch.tsx";

interface Props {
  discussion: Discussion;
  workspace: WorkspaceData;
  plan: Plan;
  briefId: string;
  agent: AgentSelection | null;
  disabled: boolean;
  onOpen: (discussionId: string) => void;
  onClose: () => void;
}

/** Hands off one brief of a plan, which can be an experiment. It is approved with the start, and not before. */
export function PlannedHandoff({ discussion, workspace, plan, briefId, agent, disabled, onOpen, onClose }: Props) {
  const { id } = discussion;
  const saved = workspace.briefs[id]!;
  const revisions = workspace.briefWork.revisions.filter((revision) => revision.discussionId === id);
  const feature = workspace.features.find((item) => item.id === id);
  const rows = planRows(plan, id, revisions, workspace.implementations);
  const found = rows.find(({ node }) => node.id === briefId);
  // The agent can take it out of the plan while this is open. Its words stay on screen with the reason.
  const [last, setLast] = useState(found);
  if (found && last?.node !== found.node) setLast(found);
  const row = found ?? last!;
  const { node } = row;
  const kind = node.type ?? "implementation";

  const designs = designsOf(workspace.designs, id);
  const planned = plannedBrief({ discussion, projects: workspace.projects, decisions: workspace.decisions, saved, node, designs });
  const { brief, markdown, pages } = planned;
  const ready = readyOutcome(revisions, plan, saved.agentVersion, node, planned);
  const branch = plannedBranch(plan, feature);
  // Work that builds on other work has to start in the same repository.
  const repositoryId = branch.repositoryId ?? row.parents.find((parent) => parent && !parent.scope.experiment)?.repositoryId;
  const [saving, setSaving] = useState(false);
  const launch = useLaunch({ workspace, projectIds: [discussion.homeProjectId, ...discussion.linkedProjectIds], planned: { ...branch, repositoryId }, agent, disabled: disabled || saving, isReady: true, onOpen });
  const approve = useApproval(id);
  const mockups = useMockupChoice(designs);
  const offered = mockupsOfOutcome(designs, node.mockups);
  const wordsOf = (document: string) => JSON.stringify([kind, node.title, document]);
  const seen = useSeenText(wordsOf(node.document), false);
  const openQuestions = brief ? briefLines(brief.openQuestions).length : 0;

  const noticeId = useId();
  const questions = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState("");
  async function park(question: string) {
    setSaving(true);
    const isParked = await parkInPlan(id, { ...saved, plan }, briefId, question);
    if (isParked) seen.expect(wordsOf(parkInDocument(node.document, question)));
    setProblem(isParked ? "" : "The question could not be parked. Review the current brief and try again.");
    setSaving(false);
  }

  const reason = disabled ? "Octave stopped working. Quit and start it again." : !found ? "This brief is no longer part of the plan." : explainOutcome(row, rows, plan, feature, brief);
  const blocked = reason ? { text: reason }
    : openQuestions > 0 ? { text: problem, noticeId }
    : seen.hasChanged ? { noticeId }
    : mockups.isPending ? { text: "Saving the mockup approval…" }
    : saving ? { text: "" } : undefined;

  return (
    <HandoffModal kind={kind} isChanged={launch.setup.changed} onClose={() => !launch.isStarting && onClose()}>
      <article tabIndex={0} aria-label="Brief">
        <BriefTitle title={node.title} ready={ready} />
        <div className="brief-body">
          {brief && <BriefText brief={brief} decisions={[]} questions={questions} disabled={launch.locked} isParking={saving} onPark={park} after={() => checkButton.current ?? button.current} />}
        </div>
      </article>
      <MockupNotice designs={designs} mockups={offered} disabled={launch.locked} choice={mockups} />
      <StartArea workspace={workspace} launch={launch} kind={kind} title={node.title} ready={ready} isBriefOnly={offered.length > 0 && pages.length === 0} blocked={blocked} button={button}
        onStart={() => launch.start(() => approve(brief!, markdown!, pages, ready))}
        notice={reason ? undefined : openQuestions > 0 ? <QuestionNotice id={noticeId} count={openQuestions} onReview={() => {
          questions.current?.focus({ preventScroll: true });
          questions.current?.scrollIntoView({ block: "start" });
        }} /> : seen.hasChanged && <ChangeNotice id={noticeId} button={checkButton} next={button} onConfirm={seen.confirm} />} />
    </HandoffModal>
  );
}
