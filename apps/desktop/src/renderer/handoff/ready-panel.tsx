import { briefDesign, briefFileName, type BriefRevision, type WorkspaceSnapshot } from "@octave/contracts";
import { StartedFrom } from "../implementation/started-from.tsx";
import "../implementation/implementation.css";
import { Select } from "../select.tsx";
import type { Designs } from "../studio/studio-state.ts";
import { DesignPicture } from "./design-choice.tsx";
import { EvidenceList, type ShowMessage } from "./evidence.tsx";

const times = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

interface ReadyPanelProps {
  revisions: BriefRevision[];
  revision: BriefRevision;
  workspace: WorkspaceSnapshot;
  designs: Designs;
  isExporting: boolean;
  status: string;
  onChoose: (id: string) => void;
  onShow: ShowMessage;
  onCopy: (markdown: string) => void;
  onSave: (name: string, markdown: string) => void;
  onSaveFolder: (revisionId: string) => void;
  onImplement: (revision: BriefRevision) => void;
  onOpen: (discussionId: string) => void;
}

/** An approved brief. It is stored as it was shown, and nothing here writes it anew. */
export function ReadyPanel({ revisions, revision, workspace, designs, status, isExporting, onChoose, onShow, onCopy, onSave, onSaveFolder, onImplement, onOpen }: ReadyPanelProps) {
  const { markdown, evidence, title, approvedAt } = revision;
  const reference = briefDesign(revision);
  const design = reference && designs.find(reference.revision ?? undefined);
  const started = workspace.implementations.filter(({ scope }) => scope.type === "brief" && scope.revisionId === revision.id);
  return (
    <>
      {revisions.length > 1 && <Select label="Version" value={revision.id} options={revisions.toReversed().map(({ id, number, approvedAt }) => ({ value: id, label: `Ready ${number} · ${times.format(new Date(approvedAt))}` }))} onChange={onChoose} />}
      <div className="brief-panel-scroll" tabIndex={0} role="group" aria-label="Approved brief">
        <pre aria-label="Approved Markdown">{markdown}</pre>
        {reference && (
          <>
            <h4>Design when it was approved</h4>
            <div className="brief-design">
              {design && <DesignPicture revision={design} />}
              <p>{design ? `${reference.label} · ${design.title}` : `${reference.label} could not be read.`}</p>
            </div>
          </>
        )}
        {evidence.length > 0 && (
          <>
            <h4>Sources when it was approved</h4>
            <EvidenceList evidence={evidence} workspace={workspace} onShow={onShow} />
          </>
        )}
      </div>
      {started.length > 0 && <StartedFrom implementations={started} workspace={workspace} onOpen={onOpen} />}
      <p className="brief-ready-state" role="status">
        {status || `Approved ${times.format(new Date(approvedAt))}`}
      </p>
      <footer>
        <button className="outline" onClick={() => onSave(briefFileName(title), markdown)}>
          Save as…
        </button>
        <button className="outline" title="The Markdown, its design and an overview in a new folder" disabled={isExporting} onClick={() => onSaveFolder(revision.id)}>
          Export folder…
        </button>
        <button className="outline" onClick={() => onCopy(markdown)}>
          Copy Markdown
        </button>
        <button className="primary" onClick={() => onImplement(revision)}>
          Implement now
        </button>
      </footer>
    </>
  );
}
