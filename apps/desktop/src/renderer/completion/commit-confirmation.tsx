import type { MergePreview } from "@octave/contracts";
import { Dialog } from "../controls.tsx";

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
        {uncommitted ? (
          <>
            <p className="lead">Octave will commit the current contents of {uncommitted.count} {uncommitted.count === 1 ? "file" : "files"} on <code>{branch}</code>, including staged, unstaged and new files. Ignored files stay out of the commit.</p>
            {uncommitted.hasMixedEdits && (
              <label className="loss">
                <input type="checkbox" required /> Use the working copies for files with both staged and unstaged edits. This replaces their staged versions.
              </label>
            )}
            <ul>{uncommitted.files.map((file, index) => <li key={index}><code>{file}</code></li>)}
              {uncommitted.count > uncommitted.files.length && <li>And {uncommitted.count - uncommitted.files.length} more</li>}
            </ul>
            <p>If the merge fails, the commit stays on this branch.</p>
            {removesCheckout && <p>After a successful merge, Octave will remove the worktree and its ignored files.</p>}
          </>
        ) : <p role="alert">The review changed. Cancel and check it again.</p>}
        <footer>
          <button type="button" className="quiet" autoFocus onClick={onClose}>Cancel</button>
          <button className="primary" disabled={disabled || !uncommitted}>Commit and merge</button>
        </footer>
      </form>
    </Dialog>
  );
}
