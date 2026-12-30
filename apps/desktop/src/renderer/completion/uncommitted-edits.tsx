import type { MergePreview } from "@octave/contracts";
import { useId, useMemo, useState, type ReactNode } from "react";
import { Checkbox, Icon } from "../controls.tsx";
import { areasOf } from "./file-areas.ts";

interface UncommittedEditsProps {
  branch: string;
  uncommitted: NonNullable<MergePreview["uncommitted"]>;
  /** The person agreed that the working copies replace what is staged. Only asked with mixed edits. */
  isAccepted: boolean;
  onAccept: (isAccepted: boolean) => void;
}

function Fold({ className, label, children }: { className: string; label: ReactNode; children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const content = useId();
  return (
    <>
      <button type="button" className={className} aria-expanded={isOpen} aria-controls={content} onClick={() => setIsOpen(!isOpen)}>{label}</button>
      <div className="merge-fold" id={content} inert={!isOpen}><div>{children}</div></div>
    </>
  );
}

/** What Octave commits on the branch of the implementation before it merges. Stands in the form that confirms it, folded, because it rarely matters there. */
export function UncommittedEdits({ branch, uncommitted, isAccepted, onAccept }: UncommittedEditsProps) {
  const { count, files, hasMixedEdits } = uncommitted;
  const areas = useMemo(() => areasOf(files), [files]);
  const isOne = count === 1;
  return (
    <>
      <div className="merge-files">
        <Fold className="merge-files-toggle" label={<>Includes {count} uncommitted {isOne ? "file" : "files"} <Icon name="disclosure" small /></>}>
          <ul className="merge-areas" aria-label="Uncommitted files by folder">
            {areas.map((area) => (
              <li key={area.name}>
                <Fold className="merge-area" label={<><Icon name="disclosure" small /><Icon name="folder" /><span>{area.name || "Top level"}</span><small>{area.files.length}</small></>}>
                  <ul>{area.files.map(({ path, folder, name }, index) => <li key={index} className="merge-file" title={path}>{folder && <small>{folder}</small>}<span>{name}</span></li>)}</ul>
                </Fold>
              </li>
            ))}
            {count > files.length && <li className="merge-more">And {count - files.length} more</li>}
          </ul>
          <p>Includes staged, unstaged and new files, but no ignored ones. If the merge fails, {isOne ? "its" : "their"} commit stays on <code title={branch}>{branch}</code></p>
        </Fold>
      </div>
      {hasMixedEdits && (
        <label className="merge-mixed">
          <Checkbox required checked={isAccepted} onChange={({ target }) => onAccept(target.checked)} />
          <span>Use the working copies for files with both staged and unstaged edits. This replaces their staged versions.</span>
        </label>
      )}
    </>
  );
}

export const WorktreeNote = () => <p className="merge-note">After the merge, the worktree and its ignored files are removed.</p>;
