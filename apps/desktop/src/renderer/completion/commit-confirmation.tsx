import type { MergePreview } from "@octave/contracts";
import { Dialog } from "../controls.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { UncommittedEdits } from "./uncommitted-edits.tsx";

interface CommitConfirmationProps {
  branch: string;
  name: string;
  /** A changed preview invalidates the edits that were offered for confirmation. */
  uncommitted: MergePreview["uncommitted"];
  removesCheckout: boolean;
  disabled: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function CommitConfirmation({ branch, name, uncommitted, removesCheckout, disabled, onClose, onConfirm }: CommitConfirmationProps) {
  return (
    <Dialog label="Commit and merge" className="editor commit-merge" onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (disabled || !uncommitted) return;
        onConfirm();
      }}>
        <h2>Commit and merge into {name}?</h2>
        {uncommitted ? <UncommittedEdits branch={branch} uncommitted={uncommitted} removesCheckout={removesCheckout} /> : <p role="alert">The review changed. Cancel and check it again.</p>}
        <footer>
          <button type="button" className="quiet" autoFocus onClick={onClose}>Cancel</button>
          <SubmitButton disabled={disabled || !uncommitted}>Commit and merge</SubmitButton>
        </footer>
      </form>
    </Dialog>
  );
}
