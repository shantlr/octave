import type { WorkspaceData } from "../workspace-state.ts";
import { briefDesigns, briefFileName, canStartEarlier, isCurrentApproval, isFree, isOfOutcome, planRows, type BriefRevision } from "@octave/contracts";
import { StartedFrom } from "../implementation/started-from.tsx";
import "../implementation/implementation.css";
import { Select } from "../select.tsx";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import type { Designs } from "../studio/studio-state.ts";
import { PreviewPage } from "../studio/preview.tsx";
import { useApprovedMockup } from "../implementation/use-approved-mockup.ts";

const times = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

interface ReadyPanelProps {
  revisions: BriefRevision[];
  revision: BriefRevision;
  workspace: WorkspaceData;
  designs: Designs;
  isExporting: boolean;
  status: string;
  onChoose: (id: string) => void;
  onCopy: (markdown: string) => void;
  onSave: (name: string, markdown: string) => Promise<void>;
  onSaveFolder: (revisionId: string) => Promise<void>;
  onHandoff: (revision: BriefRevision) => void;
  onOpen: (discussionId: string) => void;
}

/** The core decides the same. Work that started cannot start again, except in a repository that has none of it yet. */
function canLaunch({ briefs, briefWork, implementations, features, discussions, repositories }: WorkspaceData, revision: BriefRevision) {
  const saved = briefs[revision.discussionId];
  if (!saved?.plan) return false;
  const row = planRows(saved.plan, revision.discussionId, briefWork.revisions, implementations).find(({ node }) => isOfOutcome(saved.plan!, node.id, revision));
  if (!row || row.blocked) return false;
  const feature = features.find(({ id }) => id === revision.discussionId);
  if (!row.run) return isCurrentApproval(saved.plan, row.node.id, saved.agentVersion, revision) || canStartEarlier(saved.plan, feature, row.node, revision);
  const home = discussions.find(({ id }) => id === revision.discussionId);
  const used = implementations.flatMap(({ isDropped, scope, repositoryId }) => (!isDropped && scope.type === "brief" && scope.revisionId === revision.id ? [repositoryId] : []));
  return used.length > 0 && isFree(saved.plan, feature) && repositories.some(({ id, projectId }) => !used.includes(id) && (projectId === home?.homeProjectId || home?.linkedProjectIds.includes(projectId)));
}

/** An approved brief. It is stored as it was shown, and nothing here writes it anew. */
export function ReadyPanel({ revisions, revision, workspace, designs, status, isExporting, onChoose, onCopy, onSave, onSaveFolder, onHandoff, onOpen }: ReadyPanelProps) {
  const { markdown, title, approvedAt } = revision;
  const references = briefDesigns(revision);
  const started = workspace.implementations.filter(({ scope }) => scope.type === "brief" && scope.revisionId === revision.id);
  return (
    <>
      {revisions.length > 1 && <Select label="Version" value={revision.id} options={revisions.toReversed().map(({ id, number, approvedAt }) => ({ value: id, label: `Ready ${number} · ${times.format(new Date(approvedAt))}` }))} onChange={onChoose} />}
      <div className="brief-panel-scroll" tabIndex={0} role="group" aria-label="Approved brief">
        <pre aria-label="Approved Markdown">{markdown}</pre>
        {references.length > 0 && <h4>Design when it was approved</h4>}
        {references.map(ref => <ReadyPicture key={ref.id} id={revision.id} page={ref.revision!} label={ref.label} title={ref.title ?? designs.find(ref.revision!)?.title} />)}
      </div>
      {started.length > 0 && <StartedFrom implementations={started} workspace={workspace} onOpen={onOpen} />}
      <p className="brief-ready-state" role="status">
        {status || `Approved ${times.format(new Date(approvedAt))}`}
      </p>
      <footer>
        <Button className="outline" workingText="Save as" onClick={() => onSave(briefFileName(title), markdown)}>
          Save as…
        </Button>
        <Button className="outline" title="The Markdown, its design and an overview in a new folder" isWorking={isExporting} workingText="Export folder" onClick={() => onSaveFolder(revision.id)}>
          Export folder…
        </Button>
        <button className="outline" onClick={() => onCopy(markdown)}>
          Copy Markdown
        </button>
        <SubmitButton disabled={!canLaunch(workspace, revision)} onClick={() => onHandoff(revision)}>
          Review handoff
        </SubmitButton>
      </footer>
    </>
  );
}

function ReadyPicture({ id, page, label, title }: { id: string; page: string; label: string; title: string | undefined }) {
  const mockup = useApprovedMockup(id, page);
  return <div className="brief-design">
    {title && mockup && <div className="thumbnail" inert><PreviewPage id={page} html={mockup.html} title="" viewport="desktop" isThumbnail /></div>}
    <p>{title && mockup !== null ? `${label} · ${title}` : `${label} could not be read.`}</p>
  </div>;
}
