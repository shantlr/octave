import type { Brief, Discussion, Plan } from "@octave/contracts";
import { useId, useState } from "react";
import { create } from "zustand";
import { AddRepository, nameOf } from "../implementation/launch-repository.tsx";
import { useBase } from "../implementation/use-base.ts";
import { repositoryProblems } from "../review/review-text.ts";
import { Select } from "../select.tsx";
import { useWorkspaceFields } from "../workspace.ts";
import { findNameProblem, suggestName } from "./branch-name.ts";
import { allBriefs, isShared } from "./plan-words.ts";

/** What the person chose and did not save yet. It survives a look at the briefs, and a closed pane. */
interface Draft { kind?: "new" | "existing"; name?: string; existing?: string; repositoryId?: string }
const drafts = create<Record<string, Draft | undefined>>(() => ({}));

interface Options {
  discussion: Discussion;
  saved: Brief;
  plan: Plan;
  /** Git is only asked while the choice is on screen. */
  isShown: boolean;
  onSaved: () => void;
}

/** Where the work of a plan goes. Saving changes only the plan. The branch comes with the first Handoff. */
export function useDestination({ discussion, saved, plan, isShown, onSaved }: Options) {
  const { id, homeProjectId, linkedProjectIds } = discussion;
  const { repositories: all, implementations } = useWorkspaceFields(({ repositories, implementations }) => ({ repositories, implementations }));
  const draft = drafts((state) => state[id]) ?? {};
  const change = (next: Draft) => drafts.setState({ [id]: { ...draft, ...next } });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");

  const repositories = all.filter(({ projectId }) => projectId === homeProjectId || linkedProjectIds.includes(projectId));
  const wanted = draft.repositoryId ?? plan.destination?.repositoryId ?? implementations.findLast(({ repositoryId }) => repositories.some((item) => item.id === repositoryId))?.repositoryId;
  const repository = repositories.length === 1 ? repositories[0] : repositories.find((item) => item.id === wanted);
  const { look, refreshing } = useBase(isShown ? repository?.id : undefined);
  const branches = look?.status === "found" ? look.base.branches : undefined;
  const receiving = branches?.filter(({ canReceive }) => canReceive);

  // The person can have named a branch in the discussion that is there already.
  const kind = draft.kind ?? plan.destination?.kind ?? (receiving?.some(({ name }) => name === plan.branch) ? "existing" : "new");
  const name = (draft.name ?? (isShared(plan) ? plan.branch : suggestName(discussion.title))).trim();
  const existing = receiving?.find((branch) => branch.name === (draft.existing ?? plan.branch))?.name;
  const nameProblem = branches && findNameProblem(name, branches);
  const branch = kind === "new" ? (nameProblem === undefined ? name : undefined) : existing;
  const canSave = !saving && !refreshing && branches !== undefined && branch !== undefined;

  const save = async () => {
    if (!canSave || !repository) return;
    setSaving(true);
    const result = await window.octave.saveBrief(id, { ...saved, plan: { ...plan, branch, destination: { kind, repositoryId: repository.id } } }).catch(() => undefined);
    setSaving(false);
    if (result?.status !== "accepted") return setProblem("The plan has changed in the meantime. Check the destination and save it again.");
    setProblem("");
    drafts.setState({ [id]: undefined });
    onSaved();
  };
  return { repositories, repository, look, receiving, kind, name: draft.name ?? name, existing, nameProblem, problem, saving, canSave, save, change, isSuggested: isShared(plan) && !plan.destination && draft.name === undefined };
}

export function DestinationView({ plan, projectId, destination, disabled }: { plan: Plan; projectId: string; destination: ReturnType<typeof useDestination>; disabled: boolean }) {
  const { repositories, repository, look, receiving, kind, name, existing, nameProblem, problem, saving, change, isSuggested, save } = destination;
  const [field, hint] = [useId(), useId()];
  const count = plan.outcomes.length;
  const isLocked = disabled || saving;
  return <>
    <small>Feature branch · {count} {count === 1 ? "brief" : "briefs"}</small>
    <h1>Where should this work merge?</h1>
    <p>Each implementation starts from the shared branch and merges back into it. Merge the shared branch into main when {allBriefs(count)} {count === 1 ? "is" : "are"} ready.</p>
    {problem && <p role="alert">{problem}</p>}
    <div className="plan-box destination">
      <div className="destination-kind" role="group" aria-label="Shared branch">
        {([["new", "New branch"], ["existing", "Use existing"]] as const).map(([value, label]) => (
          <button key={value} type="button" className={kind === value ? "primary" : "outline"} aria-pressed={kind === value} disabled={isLocked} onClick={() => change({ kind: value })}>{label}</button>
        ))}
      </div>
      {repositories.length === 0 && <AddRepository projectId={projectId} />}
      {repositories.length > 1 && <Select label="Repository" value={repository?.id ?? ""} disabled={isLocked} onChange={(repositoryId) => change({ repositoryId })}
        options={[...(repository ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...repositories.map((option) => ({ value: option.id, label: nameOf(option, repositories), description: option.path }))]} />}
      {kind === "new" ? <>
        <label htmlFor={field}>{isSuggested ? "Agent suggestion · Edit branch name" : "Branch name"}</label>
        <input id={field} autoComplete="off" spellCheck={false} value={name} disabled={isLocked} aria-invalid={nameProblem !== undefined} aria-describedby={hint}
          onChange={({ target }) => change({ name: target.value })} onKeyDown={({ key, metaKey, ctrlKey }) => key === "Enter" && !metaKey && !ctrlKey && void save()} />
        <small id={hint} role="status" data-problem={nameProblem !== undefined}>{nameProblem ?? "Created from main at first Handoff"}</small>
      </> : <>
        <Select label="Shared branch" value={existing ?? ""} disabled={isLocked || !receiving} onChange={(value) => change({ existing: value })}
          options={[...(existing ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...(receiving ?? []).map((branch) => ({ value: branch.name, label: branch.name, description: branch.subject }))]} />
        <small>{existing === "main" ? "Without a shared branch, each brief merges into main by itself." : "Changes that are already on this branch go into main with it."}</small>
      </>}
      {look?.status === "rejected" && <p role="alert">{repositoryProblems[look.reason]}</p>}
    </div>
    <small>{count === 1 ? "You can change this until the first Handoff." : `${allBriefs(count).replace(/^./, (letter) => letter.toUpperCase())} share this destination. You can change it until the first Handoff.`}</small>
  </>;
}
