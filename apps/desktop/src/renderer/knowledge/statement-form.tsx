import { maxKnowledgeLength } from "@octave/contracts";
import type { ReactNode } from "react";
import { Form } from "../ui/form.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";

interface StatementFormProps {
  label: string;
  text: string;
  placeholder?: string;
  /** Whom the words reach. */
  reach: string;
  action: ReactNode;
  canSave: boolean;
  onText: (text: string) => void;
  onSave: () => Promise<void>;
  onLeave: () => void;
}

/** One statement in the words of the person. Escape leaves only this. */
export function StatementForm({ label, text, placeholder, reach, action, canSave, onText, onSave, onLeave }: StatementFormProps) {
  return (
    <Form className="statement-form" onSubmit={() => canSave && onSave()}>
      <textarea
        autoFocus
        aria-label={label}
        placeholder={placeholder}
        maxLength={maxKnowledgeLength}
        rows={3}
        value={text}
        onChange={({ target }) => onText(target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onLeave();
        }}
      />
      <div className="line">
        <small>{reach}</small>
        <button type="button" className="quiet" onClick={onLeave}>
          Cancel
        </button>
        <SubmitButton disabled={!canSave}>{action}</SubmitButton>
      </div>
    </Form>
  );
}
