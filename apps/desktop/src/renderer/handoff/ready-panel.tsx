import { briefFileName, type BriefRevision, type WorkspaceSnapshot } from "@octave/contracts";
import { Select } from "../select.tsx";
import { EvidenceList, type ShowMessage } from "./evidence.tsx";

const times = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

interface ReadyPanelProps {
  revisions: BriefRevision[];
  revision: BriefRevision;
  workspace: WorkspaceSnapshot;
  status: string;
  onChoose: (id: string) => void;
  onShow: ShowMessage;
  onCopy: (markdown: string) => void;
  onSave: (name: string, markdown: string) => void;
}

/** An approved brief. It is stored as it was shown, and nothing here writes it anew. */
export function ReadyPanel({ revisions, revision, workspace, status, onChoose, onShow, onCopy, onSave }: ReadyPanelProps) {
  const { markdown, evidence, title, approvedAt } = revision;
  return (
    <>
      {revisions.length > 1 && <Select label="Version" value={revision.id} options={revisions.toReversed().map(({ id, number, approvedAt }) => ({ value: id, label: `Ready ${number} · ${times.format(new Date(approvedAt))}` }))} onChange={onChoose} />}
      <div className="brief-panel-scroll" tabIndex={0} role="group" aria-label="Approved brief">
        <pre aria-label="Approved Markdown">{markdown}</pre>
        {evidence.length > 0 && (
          <>
            <h4>Sources when it was approved</h4>
            <EvidenceList evidence={evidence} workspace={workspace} onShow={onShow} />
          </>
        )}
      </div>
      <footer>
        <span role="status">{status || `Approved ${times.format(new Date(approvedAt))}`}</span>
        <button className="outline" onClick={() => onSave(briefFileName(title), markdown)}>
          Save as…
        </button>
        <button className="primary" onClick={() => onCopy(markdown)}>
          Copy Markdown
        </button>
      </footer>
    </>
  );
}
