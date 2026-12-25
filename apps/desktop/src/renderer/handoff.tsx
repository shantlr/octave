import { briefFileName, maxMessageLength, renderBrief, type Brief, type DecisionRecord, type Discussion, type WorkspaceSnapshot } from "@octave/contracts";
import { useState } from "react";
import { Dialog, Icon } from "./controls.tsx";
import type { DecisionDraft } from "./decision.tsx";
import { HandoffNotes } from "./ideas/handoff-notes.tsx";

const fields = [
  { key: "goal", label: "Goal", hint: "What should change, and for whom?" },
  { key: "openQuestions", label: "Open questions", hint: "One per line" },
  { key: "acceptanceChecks", label: "Acceptance checks", hint: "One per line" },
] as const;

interface HandoffProps {
  discussion: Discussion;
  workspace: WorkspaceSnapshot;
  brief: Brief;
  onBrief: (brief: Brief) => void;
  onDecide: (decision: DecisionDraft) => void;
  onClose: () => void;
}

export function Handoff({ discussion, workspace, brief, onBrief, onDecide, onClose }: HandoffProps) {
  const [status, setStatus] = useState("");
  const decisions = workspace.decisions.filter(({ discussionId, status }) => discussionId === discussion.id && status === "active");
  const markdown = renderBrief({ discussion, projects: workspace.projects, decisions, brief });

  const change = (changes: Partial<Brief>) => {
    const next = { ...brief, ...changes };
    onBrief(next);
    window.octave.saveBrief(discussion.id, next).then(
      () => setStatus(""),
      () => setStatus("Your last change was not saved."),
    );
  };
  const copy = () =>
    window.octave.copyText(markdown).then(
      () => setStatus("Copied"),
      () => setStatus("Could not copy the brief."),
    );
  const save = () =>
    window.octave.exportBrief(briefFileName(discussion.title), markdown).then(
      (result) => setStatus({ saved: "Saved", cancelled: "", failed: "Could not write the file. Choose another folder." }[result.status]),
      () => setStatus("Could not save the brief."),
    );

  return (
    <Dialog label="Handoff" className="handoff" onClose={onClose}>
      <div className="brief-fields">
        <h2>Handoff</h2>
        <p className="lead">A brief for the next agent or person. Messages and drafts stay here.</p>
        {fields.map(({ key, label, hint }) => (
          <div key={key}>
            <label className="field-label" htmlFor={`brief-${key}`}>
              {label}
            </label>
            <textarea id={`brief-${key}`} rows={3} placeholder={hint} maxLength={maxMessageLength} value={brief[key]} onChange={({ target }) => change({ [key]: target.value })} />
          </div>
        ))}
        <HandoffNotes discussion={discussion} workspace={workspace} goal={brief.goal} onGoal={(goal) => change({ goal })} />
        <fieldset>
          <legend className="field-label">Decisions</legend>
          {decisions.length === 0 && <p className="none">None yet.</p>}
          {decisions.map((decision) => (
            <DecisionRow
              key={decision.id}
              decision={decision}
              isIncluded={!brief.excludedDecisionIds.includes(decision.id)}
              onInclude={(isIncluded) => change({ excludedDecisionIds: isIncluded ? brief.excludedDecisionIds.filter((id) => id !== decision.id) : [...brief.excludedDecisionIds, decision.id] })}
              onEdit={() => onDecide({ record: decision, isNew: false })}
            />
          ))}
          <button
            className="outline add-decision"
            onClick={() => onDecide({ record: { id: `decision-${crypto.randomUUID()}`, discussionId: discussion.id, sourceEntryId: null, text: "", rationale: "", status: "active" }, isNew: true })}
          >
            <Icon name="plus" /> Add a decision
          </button>
        </fieldset>
      </div>
      <div className="brief-preview">
        <h3>Preview</h3>
        <pre tabIndex={0} aria-label="Brief preview">
          {markdown}
        </pre>
        <footer>
          <span role="status">{status}</span>
          <button className="outline" onClick={() => void save()}>
            Save as…
          </button>
          <button className="primary" onClick={() => void copy()}>
            Copy Markdown
          </button>
        </footer>
      </div>
    </Dialog>
  );
}

function DecisionRow({ decision, isIncluded, onInclude, onEdit }: { decision: DecisionRecord; isIncluded: boolean; onInclude: (isIncluded: boolean) => void; onEdit: () => void }) {
  return (
    <div className="decision-row">
      <label>
        <input type="checkbox" checked={isIncluded} onChange={({ target }) => onInclude(target.checked)} />
        <span>{decision.text}</span>
      </label>
      <button className="quiet" aria-label={`Edit decision: ${decision.text}`} onClick={onEdit}>
        Edit
      </button>
    </div>
  );
}
