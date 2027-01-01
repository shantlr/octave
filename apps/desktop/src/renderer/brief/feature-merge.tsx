import { branchNameOf, planProgress, type FeatureBranch } from "@octave/contracts";
import { useState } from "react";
import { Dialog, Icon } from "../controls.tsx";
import { Button } from "../ui/button.tsx";
import { SubmitButton } from "../ui/submit-button.tsx";
import { conflictOf } from "./feature-conflict.tsx";
import { countDrafts, type PlanRow } from "./plan-words.ts";

/** The shared branch in the footer of the plan: how far it is, and the way into main. */
export function FeatureMerge({ feature, rows, disabled }: { feature: FeatureBranch; rows: PlanRow[]; disabled: boolean }) {
  const name = branchNameOf(feature.ref);
  const { merged, drafts, canMerge } = planProgress(rows);
  const { status, issue } = feature.merge ?? {};
  const [isAsking, setIsAsking] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [problem, setProblem] = useState("");
  const isMerging = isSending || status === "merging";
  const isDone = status === "merged";
  const hasConflict = conflictOf(feature, rows) !== undefined;
  const isConfirming = isAsking && canMerge && !hasConflict && !isDone && !isMerging;

  const merge = async () => {
    setIsAsking(false);
    setIsSending(true);
    setProblem("");
    const result = await window.octave.features.merge(feature.id, drafts.map(({ node }) => node.id)).catch(() => undefined);
    setIsSending(false);
    // What Git said is part of the feature, and is still there after a restart.
    if (!result) setProblem("Octave did not answer. Try again.");
    else if (result.status === "rejected" && result.reason !== "blocked") setProblem(result.reason === "stale" ? result.message : "This branch is not there any more.");
  };
  // Conflicts have a notice of their own.
  const reason = problem || (status === "failed" && !hasConflict && issue?.message);

  return <>
    {reason && canMerge && !isMerging && <p role="alert" className="feature-problem"><strong>Not merged into main.</strong> {reason}</p>}
    <div className="feature-merge" role="group" aria-label="Shared branch">
      {isConfirming && drafts.length === 0 ? <>
        <span>Merge <b>{name}</b> into local main?</span>
        <span className="push" />
        <button type="button" className="outline" autoFocus onClick={() => setIsAsking(false)}>Cancel</button>
        <SubmitButton type="button" disabled={disabled} onClick={merge}>Confirm merge</SubmitButton>
      </> : <>
        <span className="feature-name" title={name}><Icon name="branch" small /> <code>{name}</code></span>
        <small role="status">{isDone ? "Merged into main" : isMerging ? "Merging into main…" : `${merged.length} of ${rows.length} merged`}</small>
        {canMerge && !isDone && <><span className="push" /><Button type="button" className="primary" isWorking={isMerging} disabled={disabled || hasConflict} title={hasConflict ? "Resolve the conflicts first" : undefined} onClick={() => setIsAsking(true)}>Merge into main</Button></>}
      </>}
    </div>
    {isConfirming && drafts.length > 0 && <MergeWithDrafts name={name} drafts={drafts} disabled={disabled} onClose={() => setIsAsking(false)} onConfirm={() => void merge()} />}
  </>;
}

function MergeWithDrafts({ name, drafts, disabled, onClose, onConfirm }: { name: string; drafts: PlanRow[]; disabled: boolean; onClose: () => void; onConfirm: () => void }) {
  const title = `Merge into main with ${countDrafts(drafts.length)} remaining?`;
  return <Dialog label={title} className="merge-with-drafts" onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!disabled) onConfirm();
    }}>
      <h2>{title}</h2>
      <p>All changes on <code>{name}</code> will merge into local <b>main</b>.</p>
      <ul>{drafts.map(({ node }) => <li key={node.id}>{node.title}<small>Draft</small></li>)}</ul>
      <p>{drafts.length === 1 ? "This draft stays" : "These drafts stay"} open. When you start work later, Handoff will use <b>main</b>.</p>
      <footer>
        <button type="button" className="outline" autoFocus onClick={onClose}>Cancel</button>
        <SubmitButton disabled={disabled}>Merge into main</SubmitButton>
      </footer>
    </form>
  </Dialog>;
}
