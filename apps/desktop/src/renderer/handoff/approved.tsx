import { briefDesigns, isFree, mainRef, type AgentSelection, type BriefRevision, type Discussion } from "@octave/contracts";
import { briefText } from "../implementation/brief-text.ts";
import { plannedBranch } from "../implementation/launch-branches.ts";
import { Markdown } from "../markdown.tsx";
import type { WorkspaceData } from "../workspace-state.ts";
import { ApprovedMockups } from "./mockup-notice.tsx";
import { BriefTitle, HandoffModal, StartArea } from "./modal.tsx";
import { useLaunch } from "./use-launch.tsx";

interface Props {
  discussion: Discussion;
  workspace: WorkspaceData;
  revision: BriefRevision;
  agent: AgentSelection | null;
  disabled: boolean;
  onOpen: (discussionId: string) => void;
  onClose: () => void;
}

/** Starts a version from the history exactly as it was approved, whatever the brief says by now. */
export function ApprovedHandoff({ discussion, workspace, revision, agent, disabled, onOpen, onClose }: Props) {
  const plan = workspace.briefs[discussion.id]?.plan;
  const feature = workspace.features.find(({ id }) => id === discussion.id);
  const isOpen = !!plan && isFree(plan, feature);
  const planned = plan && !isOpen ? plannedBranch(plan, feature) : undefined;
  const launch = useLaunch({ workspace, projectIds: [discussion.homeProjectId, ...discussion.linkedProjectIds], planned, suggestedRef: isOpen && plan.outcomes.length > 1 ? mainRef : undefined, agent, disabled, isReady: true, onOpen });
  const kind = revision.artifacts.some(({ kind, briefType }) => kind === "outcome" && briefType === "experiment") ? "experiment" : "implementation";
  const flows = revision.artifacts.filter((reference) => reference.kind === "studio-flow");
  const text = briefText(revision.markdown, [...briefDesigns(revision), ...flows]).replace(/^- \[ \] /gm, "- ");
  return (
    <HandoffModal kind={kind} isChanged={launch.setup.changed} onClose={() => !launch.isStarting && onClose()}>
      <article tabIndex={0} aria-label="Brief">
        <BriefTitle title={revision.title} ready={revision} />
        <div className="brief-body">
          <div aria-label="Brief preview"><Markdown text={/^\s*#/.test(text) ? text : `## Goal\n\n${text}`} entryId={null} comments={undefined} /></div>
          {flows.map(({ id, label }) => <p className="handoff-flow" key={id}>{label}</p>)}
        </div>
      </article>
      <ApprovedMockups revision={revision} references={briefDesigns(revision)} />
      <StartArea workspace={workspace} launch={launch} kind={kind} title={revision.title} ready={revision} isBriefOnly={false} blocked={disabled ? { text: "Octave stopped working. Quit and start it again." } : undefined}
        onStart={() => launch.start(() => Promise.resolve({ status: "approved", revisionId: revision.id }))} />
    </HandoffModal>
  );
}
