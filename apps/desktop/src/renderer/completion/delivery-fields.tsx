import { branchNameOf, type ImplementationResults, type RepositoryDelivery } from "@octave/contracts";
import { useEffect, useState } from "react";
import { Select } from "../select.tsx";
import "./completion.css";

export const noDelivery: RepositoryDelivery = { mode: null, targetRef: null, removesCheckout: false };

const modeNames = { ask: "Ask at the first merge", local: "Direct local merge", manual: "Manual" };

/** How finished work of one repository gets into a branch. Stands below the repository in the settings of its project. */
export function DeliveryFields({ repositoryId, name, delivery, ownBranches, onChange }: { repositoryId: string; name: string; delivery: RepositoryDelivery; /** Of implementations, which cannot be a destination. */ ownBranches: ReadonlySet<string>; onChange: (delivery: RepositoryDelivery) => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const [look, setLook] = useState<ImplementationResults["implementation.look"]>();
  useEffect(() => {
    if (!isOpen) return;
    let isCurrent = true;
    void window.octave.implementations.look(repositoryId).then(
      (found) => isCurrent && setLook(found),
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [repositoryId, isOpen]);
  const { mode, targetRef, removesCheckout } = delivery;
  const branches = look?.status === "found" ? look.base.branches.filter(({ ref }) => !ownBranches.has(ref)).map(({ ref }) => ref) : [];
  const isMissing = look?.status === "found" && targetRef !== null && !branches.includes(targetRef);

  return (
    <details className="delivery" onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}>
      <summary aria-label={`Merging for ${name}`}>{summarize(delivery)}</summary>
      <div>
        <Select label="Merging" value={mode ?? "ask"} options={Object.entries(modeNames).map(([value, label]) => ({ value, label }))} onChange={(value) => onChange({ ...delivery, mode: value === "ask" ? null : (value as "local" | "manual") })} />
        <Select
          label="Local branch"
          value={targetRef ?? ""}
          options={[{ value: "", label: "Ask at each start" }, ...(targetRef !== null && !branches.includes(targetRef) ? [{ value: targetRef, label: branchNameOf(targetRef) }] : []), ...branches.map((ref) => ({ value: ref, label: branchNameOf(ref) }))]}
          onChange={(value) => onChange({ ...delivery, targetRef: value || null })}
        />
        {isMissing && <p role="alert">There is no local branch {branchNameOf(targetRef)} any more. Choose another one.</p>}
        <label>
          <input type="checkbox" checked={removesCheckout} onChange={({ target }) => onChange({ ...delivery, removesCheckout: target.checked })} /> Remove the worktree after a merge
        </label>
        <p>
          {mode === "manual" ? "You merge by hand, for example with a pull request. Octave changes nothing in the branch." : "Octave merges into this branch on your computer when you say so. It never pushes."} New implementations start from this branch. The ones that have started keep their destination.
        </p>
      </div>
    </details>
  );
}

function summarize({ mode, targetRef, removesCheckout }: RepositoryDelivery) {
  const branch = targetRef && branchNameOf(targetRef);
  const way = mode === "local" ? `Merges directly${branch ? ` into ${branch}` : ""}` : mode === "manual" ? `Merged by hand${branch ? ` into ${branch}` : ""}` : branch ? `Goes to ${branch}` : "Choose how finished work is merged";
  return `${way}${removesCheckout && mode !== "manual" ? " · removes the worktree" : ""}`;
}
