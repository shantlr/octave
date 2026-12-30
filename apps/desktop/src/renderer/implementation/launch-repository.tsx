import type { WorkspaceData } from "../workspace-state.ts";
import { branchNameOf, type ProjectRepository } from "@octave/contracts";
import { useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { repositoryProblems } from "../review/review-text.ts";
import { Select } from "../select.tsx";
import { launchBranches, sharedStart, type BranchChoices, type PlannedBranch } from "./launch-branches.ts";
import { useBase } from "./use-base.ts";
import { shortCommit } from "./words.ts";

const times = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function useLaunchRepository(workspace: WorkspaceData, projectIds: string[], planned?: PlannedBranch) {
  const repositories = workspace.repositories.filter(({ id, projectId }) => projectIds.includes(projectId) && (!planned?.repositoryId || id === planned.repositoryId));
  // From when the dialog opened. A launch elsewhere must not change which repository is about to be used.
  const [earlier] = useState(workspace.implementations);
  const [chosenIds, setChosenIds] = useState(() => new Map<string, string>());
  const scope = projectIds.join();
  const chosenId = chosenIds.get(scope) ?? earlier.findLast(({ repositoryId }) => repositories.some(({ id }) => id === repositoryId))?.repositoryId;
  const setChosenId = (id: string) => setChosenIds((current) => new Map(current).set(scope, id));
  const repository = repositories.length === 1 ? repositories[0] : repositories.find(({ id }) => id === chosenId);
  const { look, refreshing, lookAgain } = useBase(repository?.id);
  const base = look?.status === "found" ? look.base : undefined;
  const [choices, setChoices] = useState(() => new Map<string, BranchChoices>());
  const choose = (change: BranchChoices) => {
    if (!repository) return;
    setChoices((current) => new Map(current).set(repository.id, { ...current.get(repository.id), ...change }));
  };
  const chosen = repository && choices.get(repository.id);
  const branches = launchBranches(base?.branches ?? [], planned?.ref ?? repository?.delivery?.targetRef ?? null, chosen);
  const { branch, target } = branches;
  const shared = planned?.isShared && base ? sharedStart(planned, base.branches) : undefined;
  const launch = refreshing || !repository ? undefined
    : planned?.isShared ? shared && "launch" in shared ? { repositoryId: repository.id, ...shared.launch } : undefined
    : branch && target ? { repositoryId: repository.id, baseRef: branch.ref, base: branch.commit, targetRef: target.ref }
    : undefined;
  return { repositories, repository, look, base, planned, shared, lookAgain, ...branches, refreshing, launch, hasChosenStart: chosen?.start !== undefined, isChanged: chosenIds.size > 0 || choices.size > 0, setChosenId, choose };
}

export function LaunchRepositoryFields({ choice, projectId, brief = false, remote = false }: { remote?: boolean; brief?: boolean; choice: ReturnType<typeof useLaunchRepository>; projectId: string }) {
  const { repositories, repository, look, base, planned, shared, branch, targets, target, setChosenId, choose } = choice;
  return (
    <>
      {repositories.length === 0 ? (
        <AddRepository projectId={projectId} />
      ) : repositories.length === 1 && brief ? (
        <div className="launch-repository" title={repository!.path}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
            <rect x="2" y="1" width="12" height="14" rx="2" /><path d="M2 12h12M5 4v5" />
          </svg>
          {repository!.name}
        </div>
      ) : repositories.length === 1 ? (
        <div className="field">
          <span>Repository</span>
          <span className="fixed" title={repository!.path}>
            {repository!.name}
          </span>
        </div>
      ) : (
        <Select label="Repository" value={repository?.id ?? ""} options={[...(repository ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...repositories.map((option) => ({ value: option.id, label: nameOf(option, repositories), description: option.path }))]} onChange={setChosenId} />
      )}
      {repository && planned?.isShared && (
        <div>
          <div className="field">
            <span>Shared branch</span>
            <span className="fixed">{branchNameOf(planned.ref)}</span>
          </div>
          <div className="launch-base">
            {look?.status === "rejected" && <p role="alert">{repositoryProblems[look.reason]}</p>}
            {shared && "base" in shared && <p title={shared.base.subject}>{planned.isNew ? "This Handoff creates it from main" : "Starts here and merges back into it"} · {shortCommit(shared.base.commit)}</p>}
          </div>
        </div>
      )}
      {repository && !planned?.isShared && (
        <div>
          {base && (
            <Select
              label="Start from"
              value={branch?.ref ?? ""}
              options={[...(branch ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...base.branches.map(({ ref, name, commit, subject }) => ({ value: ref, label: `${name} · ${shortCommit(commit)}`, description: subject }))]}
              onChange={(ref) => choose({ start: ref })}
            />
          )}
          <div className="launch-base">
            {look?.status === "rejected" && <p role="alert">{repositoryProblems[look.reason]}</p>}
            {base?.branches.length === 0 && <p role="alert">This repository has no commit on a local branch yet. Commit something first.</p>}
            {branch && base && (
              <>
                <p title={branch.subject}>
                  {branch.subject} <small>{times.format(new Date(branch.committedAt))}</small>
                </p>
                {!brief && <p className="stays-out">{describeEdits(base.editedFiles, repository.name)}</p>}
              </>
            )}
          </div>
        </div>
      )}
      {repository && !planned?.isShared && base && base.branches.length > 0 && (
        <Select
          label="Merge into"
          value={target?.ref ?? ""}
          options={[...(target ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...targets.map(({ ref, name }) => ({ value: ref, label: name }))]}
          onChange={(ref) => choose({ destination: ref })}
        />
      )}
      {brief && repository && base && (branch || planned?.isShared) && <p className="launch-note">{remote ?
        "The runner receives the selected commit and its history. Setup, edits and tests run there. Local edits stay on this Mac." :
        describeEdits(base.editedFiles, repository.name)}</p>}
    </>
  );
}

function describeEdits(count: number | null, name: string) {
  const start = `Works on a branch and in a folder of its own. `;
  if (count === null) return `${start}What is not committed in ${name} stays out.`;
  if (count === 0) return `${start}Your checkout of ${name} stays as it is.`;
  return `${start}${count === 1 ? "One file" : `${count} files`} in ${name} ${count === 1 ? "has" : "have"} changes that are not committed. They stay there, and the agent does not get them.`;
}

export const nameOf = ({ id, name, path }: ProjectRepository, all: ProjectRepository[]) => (all.some((other) => other.id !== id && other.name === name) ? path.split("/").slice(-2).join("/") : name);

/** A project without a repository can still get one here, so nobody has to start again from the settings. */
export function useAddRepository(projectId: string, onAdded?: () => void) {
  const [problem, setProblem] = useState("");
  const isChoosing = useRef(false);
  const add = async () => {
    if (isChoosing.current) return;
    isChoosing.current = true;
    const found = await window.octave.review.chooseRepository().catch(() => ({ status: "rejected", reason: "failed" }) as const);
    if (found.status === "rejected") setProblem(repositoryProblems[found.reason]);
    if (found.status === "found") {
      const saved = await window.octave.review.saveRepositories(projectId, [found.path]).catch(() => undefined);
      setProblem(saved?.status === "accepted" ? "" : "The repository was not saved. Try again.");
      if (saved?.status === "accepted") onAdded?.();
    }
    isChoosing.current = false;
  };
  return { add, problem };
}

export const noRepository = "The project has none yet. The one you choose is added to it.";

export function AddRepository({ projectId }: { projectId: string }) {
  const { add, problem } = useAddRepository(projectId);
  return (
    <div>
      <div className="field">
        <span>Repository</span>
        <button type="button" className="outline" onClick={() => void add()}>
          <Icon name="plus" /> Choose repository…
        </button>
      </div>
      <p className="launch-hint" role={problem ? "alert" : undefined}>
        {problem || noRepository}
      </p>
    </div>
  );
}
