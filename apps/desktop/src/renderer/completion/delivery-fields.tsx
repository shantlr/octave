import { Checkbox } from "../controls.tsx";
import { branchNameOf, type MergeMethod, type RepositoryDelivery } from "@octave/contracts";
import { useState } from "react";
import { useBase } from "../implementation/use-base.ts";
import { Select } from "../select.tsx";
import "./completion.css";

const modeNames = { ask: "Ask at the first merge", local: "Direct local merge", manual: "Manual" };

const methodNames: Record<MergeMethod, string> = { squash: "Squash into one commit", merge: "Keep all commits" };

/** How finished work of one repository gets into a branch. Stands below the repository in the settings of its project. */
export function DeliveryFields({ repositoryId, name, delivery, onChange }: { repositoryId: string; name: string; delivery: RepositoryDelivery; onChange: (delivery: RepositoryDelivery) => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const { look } = useBase(isOpen ? repositoryId : undefined);
  const { mode, targetRef, removesCheckout, method } = delivery;
  const branches = look?.status === "found" ? look.base.branches.filter(({ canReceive }) => canReceive).map(({ ref }) => ref) : [];
  const isMissing = look?.status === "found" && targetRef !== null && !branches.includes(targetRef);

  return (
    <details className="delivery" onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}>
      <summary aria-label={`Merging for ${name}`}>{summarize(delivery)}</summary>
      <div>
        <Select label="Merging" value={mode ?? "ask"} options={Object.entries(modeNames).map(([value, label]) => ({ value, label }))} onChange={(value) => onChange({ ...delivery, mode: value === "ask" ? null : (value as "local" | "manual") })} />
        {mode !== "manual" && <Select label="Merge method" value={method} options={Object.entries(methodNames).map(([value, label]) => ({ value, label }))} onChange={(value) => onChange({ ...delivery, method: value as MergeMethod })} />}
        <Select
          label="Local branch"
          value={targetRef ?? ""}
          options={[{ value: "", label: "Ask at each start" }, ...(targetRef !== null && !branches.includes(targetRef) ? [{ value: targetRef, label: branchNameOf(targetRef) }] : []), ...branches.map((ref) => ({ value: ref, label: branchNameOf(ref) }))]}
          onChange={(value) => onChange({ ...delivery, targetRef: value || null })}
        />
        {isMissing && <p role="alert">The local branch {branchNameOf(targetRef)} is unavailable as a destination. Choose another one.</p>}
        <label>
          <Checkbox checked={removesCheckout} onChange={({ target }) => onChange({ ...delivery, removesCheckout: target.checked })} /> Remove the worktree after a merge
        </label>
        <p>
          {mode === "manual" ? "You merge by hand, for example with a pull request. Octave changes nothing in the branch." : `Octave merges into this branch on your computer when you say so. It never pushes. ${method === "squash" ? "The branch gets one commit, with a message that you review first." : "The branch gets every commit of the implementation."}`} New implementations start from this branch. The ones that have started keep their destination.
        </p>
      </div>
    </details>
  );
}

function summarize({ mode, targetRef, removesCheckout, method }: RepositoryDelivery) {
  const branch = targetRef && branchNameOf(targetRef);
  const way = mode === "local" ? `${method === "squash" ? "Squashes and merges" : "Merges directly"}${branch ? ` into ${branch}` : ""}` : mode === "manual" ? `Merged by hand${branch ? ` into ${branch}` : ""}` : branch ? `Goes to ${branch}` : "Choose how finished work is merged";
  const isDecided = mode === "local" || (mode === null && branch);
  return `${way}${removesCheckout && isDecided ? " · removes the worktree" : ""}`;
}
