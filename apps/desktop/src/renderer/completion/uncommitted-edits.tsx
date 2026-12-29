import { Checkbox } from "../controls.tsx";
import type { MergePreview } from "@octave/contracts";

/** What Octave commits on the branch of the implementation before it merges. Stands in the form that confirms it. */
export function UncommittedEdits({ branch, uncommitted, removesCheckout }: { branch: string; uncommitted: NonNullable<MergePreview["uncommitted"]>; removesCheckout: boolean }) {
  const { count, files, hasMixedEdits } = uncommitted;
  return (
    <>
      <p className="lead">Octave will commit the current contents of {count} {count === 1 ? "file" : "files"} on <code>{branch}</code>, including staged, unstaged and new files. Ignored files stay out of the commit.</p>
      {hasMixedEdits && (
        <label className="loss">
          <Checkbox required /> Use the working copies for files with both staged and unstaged edits. This replaces their staged versions.
        </label>
      )}
      <ul>{files.map((file, index) => <li key={index}><code>{file}</code></li>)}
        {count > files.length && <li>And {count - files.length} more</li>}
      </ul>
      <p>If the merge fails, the commit stays on this branch.</p>
      {removesCheckout && <p>After a successful merge, Octave will remove the worktree and its ignored files.</p>}
    </>
  );
}
