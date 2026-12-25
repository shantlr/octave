import { maxMessageLength, type DecisionRecord } from "@octave/contracts";
import { useState } from "react";
import { Dialog } from "./controls.tsx";

export interface DecisionDraft {
  record: DecisionRecord;
  isNew: boolean;
}

export function DecisionDialog({ draft, problem, onSave, onClose }: { draft: DecisionDraft; problem: string; onSave: (decision: DecisionRecord) => void; onClose: () => void }) {
  const [text, setText] = useState(draft.record.text);
  const [rationale, setRationale] = useState(draft.record.rationale);
  return (
    <Dialog label="Decision" className="editor" isChanged={text !== draft.record.text || rationale !== draft.record.rationale} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) onSave({ ...draft.record, text, rationale, status: "active" });
        }}
      >
        <h2>{draft.isNew ? "Add a decision" : "Decision"}</h2>
        <p className="lead">Write down what was settled. It joins the handoff.</p>
        <label className="field-label" htmlFor="decision-text">
          Decision
        </label>
        <textarea id="decision-text" autoFocus rows={3} maxLength={maxMessageLength} value={text} onChange={({ target }) => setText(target.value)} />
        <label className="field-label" htmlFor="decision-why">
          Why <small>Optional</small>
        </label>
        <textarea id="decision-why" rows={3} maxLength={maxMessageLength} value={rationale} onChange={({ target }) => setRationale(target.value)} />
        <footer>
          <span role="alert">{problem}</span>
          {!draft.isNew && (
            <button type="button" className="quiet" onClick={() => onSave({ ...draft.record, status: "withdrawn" })}>
              Withdraw
            </button>
          )}
          <button className="primary" disabled={text.trim() === ""}>
            {draft.isNew ? "Add decision" : "Save changes"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
