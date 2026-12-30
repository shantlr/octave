import type { MergePreview } from "@octave/contracts";
import { useState } from "react";
import { Dialog, focusFirst } from "../controls.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { UncommittedEdits, WorktreeNote } from "./uncommitted-edits.tsx";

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
  const [isAccepted, setIsAccepted] = useState(false);
  const canConfirm = !disabled && !!uncommitted && (!uncommitted.hasMixedEdits || isAccepted);
  return (
    <Dialog label="Commit and merge" className="commit-merge" onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (canConfirm) onConfirm();
      }}>
        <h2>Commit and merge into {name}?</h2>
        <p className="summary">Octave commits the remaining files on the branch first, then merges it.</p>
        {uncommitted ? (
          <>
            <UncommittedEdits branch={branch} uncommitted={uncommitted} isAccepted={isAccepted} onAccept={setIsAccepted} />
            {removesCheckout && <WorktreeNote />}
          </>
        ) : <p role="alert">The review changed. Cancel and check it again.</p>}
        <footer>
          <button type="button" className="outline" ref={focusFirst} onClick={onClose}>Cancel</button>
          <SubmitButton disabled={!canConfirm}>Commit and merge</SubmitButton>
        </footer>
      </form>
    </Dialog>
  );
}
