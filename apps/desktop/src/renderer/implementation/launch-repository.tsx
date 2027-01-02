import type { WorkspaceData } from "../workspace-state.ts";
import { branchNameOf, type ProjectRepository } from "@octave/contracts";
import { useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { repositoryProblems } from "../review/review-text.ts";
import { Select } from "../select.tsx";
import { launchBranches, sharedStart, type BranchChoices, type PlannedBranch } from "./launch-branches.ts";
import { useBase } from "./use-base.ts";
import { shortCommit } from "./words.ts";
import { Button } from "../ui/button.tsx";

const times = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function useLaunchRepository(workspace: WorkspaceData, projectIds: string[], planned?: PlannedBranch, suggestedRef?: string) {
  const repositories = workspace.repositories.filter(({ id, projectId }) => projectIds.includes(projectId) && (!planned?.repositoryId || id === planned.repositoryId));
  // From when the dialog opened. A launch elsewhere must not change which repository is about to be used.
  const [earlier] = useState(workspace.implementations);
  const [chosenIds, setChosenIds] = useState(() => new Map<string, string>());
  const scope = projectIds.join();
  const chosenId = chosenIds.get(scope) ?? earlier.findLast(({ repositoryId }) => repositories.some(({ id }) => id === repositoryId))?.repositoryId;
  const setChosenId = (id: string) => setChosenIds((current) => new Map(current).set(scope, id));
  // One that was just added is known by its path until the core has given it an ID.
  const repository = repositories.length === 1 ? repositories[0] : repositories.find(({ id, path }) => id === chosenId || path === chosenId);
  const { look, refreshing, lookAgain } = useBase(repository?.id);
  const base = look?.status === "found" ? look.base : undefined;
  const [choices, setChoices] = useState(() => new Map<string, BranchChoices>());
  const choose = (change: BranchChoices) => {
    if (!repository) return;
    setChoices((current) => new Map(current).set(repository.id, { ...current.get(repository.id), ...change }));
  };
  const chosen = repository && choices.get(repository.id);
  const suggested = base?.branches.some(({ ref, canReceive }) => ref === suggestedRef && canReceive) ? suggestedRef : undefined;
  const branches = launchBranches(base?.branches ?? [], planned?.ref ?? suggested ?? repository?.delivery?.targetRef ?? null, chosen);
  const { branch, target } = branches;
  const fixed = planned && base ? sharedStart(planned, base.branches) : undefined;
  const launch = refreshing || !repository ? undefined
    : planned ? fixed && "launch" in fixed ? { repositoryId: repository.id, ...fixed.launch } : undefined
    : branch && target ? { repositoryId: repository.id, baseRef: branch.ref, base: branch.commit, targetRef: target.ref }
    : undefined;
  return { repositories, repository, look, base, planned, fixed, lookAgain, ...branches, refreshing, launch, hasChosenStart: chosen?.start !== undefined, isChanged: chosenIds.size > 0 || choices.size > 0, setChosenId, choose };
}

export function LaunchRepositoryFields({ choice, projectId }: { choice: ReturnType<typeof useLaunchRepository>; projectId: string }) {
  const { repositories, repository, look, base, branch, targets, target, setChosenId, choose } = choice;
  return (
    <>
      {repositories.length === 0 ? (
        <AddRepository projectId={projectId} />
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
      {repository && (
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
            {base?.branches.length === 0 && <p role="alert">{noCommits}</p>}
            {branch && base && (
              <>
                <p title={branch.subject}>
                  {branch.subject} <small>{times.format(new Date(branch.committedAt))}</small>
                </p>
                <p className="stays-out">{describeEdits(base.editedFiles, repository.name)}</p>
              </>
            )}
          </div>
        </div>
      )}
      {repository && base && base.branches.length > 0 && (
        <Select
          label="Merge into"
          value={target?.ref ?? ""}
          options={[...(target ? [] : [{ value: "", label: "Choose…", disabled: true }]), ...targets.map(({ ref, name }) => ({ value: ref, label: name }))]}
          onChange={(ref) => choose({ destination: ref })}
        />
      )}
    </>
  );
}

export const noCommits = "This repository has no commit on a local branch yet. Commit something first.";

/** The first thing that is missing about the place of the work. Empty when nothing is, also while the branches are being looked at. */
export function findPlaceProblem({ repositories, repository, look, base, planned, fixed, branch, target, missingRef }: ReturnType<typeof useLaunchRepository>): { part: "repository" | "start" | "target"; text: string } | undefined {
  if (repositories.length === 0 && planned?.repositoryId) return { part: "repository", text: `The repository of ${branchNameOf(planned.ref)} is no longer part of this project.` };
  if (!repository) return { part: "repository", text: "Choose a repository." };
  if (look?.status === "rejected") return { part: "repository", text: repositoryProblems[look.reason] };
  if (!base) return undefined;
  if (base.branches.length === 0) return { part: "repository", text: noCommits };
  if (planned) return fixed && "problem" in fixed ? { part: "start", text: fixed.problem } : undefined;
  if (missingRef !== null) return { part: "start", text: `The local branch ${branchNameOf(missingRef)} is no longer available. Choose where to start.` };
  if (!branch) return { part: "start", text: "Choose a branch to start from." };
  return target ? undefined : { part: "target", text: "Choose a branch to merge into." };
}

export function describeEdits(count: number | null, name: string) {
  const start = `Works on a branch and in a folder of its own. `;
  if (count === null) return `${start}What is not committed in ${name} stays out.`;
  if (count === 0) return `${start}Your checkout of ${name} stays as it is.`;
  return `${start}${count === 1 ? "One file" : `${count} files`} in ${name} ${count === 1 ? "has" : "have"} changes that are not committed. They stay there, and the agent does not get them.`;
}

export const nameOf = ({ id, name, path }: ProjectRepository, all: ProjectRepository[]) => (all.some((other) => other.id !== id && other.name === name) ? path.split("/").slice(-2).join("/") : name);

/** A project without a repository that works can still get one here, so nobody has to start again from the settings. `known` stay in the project. */
export function useAddRepository(projectId: string, onAdded?: (path: string) => void, known: readonly string[] = []) {
  const [problem, setProblem] = useState("");
  const isChoosing = useRef(false);
  const add = async () => {
    if (isChoosing.current) return;
    isChoosing.current = true;
    const found = await window.octave.review.chooseRepository().catch(() => ({ status: "rejected", reason: "failed" }) as const);
    if (found.status === "rejected") setProblem(repositoryProblems[found.reason]);
    if (found.status === "found") {
      const saved = await window.octave.review.saveRepositories(projectId, [...new Set([...known, found.path])]).catch(() => undefined);
      setProblem(saved?.status === "accepted" ? "" : "The repository was not saved. Try again.");
      if (saved?.status === "accepted") onAdded?.(found.path);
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
        <Button type="button" className="outline" workingText={<><Icon name="plus" /> Choose repository</>} onClick={add}>
          <Icon name="plus" /> Choose repository…
        </Button>
      </div>
      <p className="launch-hint" role={problem ? "alert" : undefined}>
        {problem || noRepository}
      </p>
    </div>
  );
}
