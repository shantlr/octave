import { Opal } from "../ui/opal.tsx";
import { branchNameOf, type Project } from "@octave/contracts";
import { Icon } from "../controls.tsx";
import { repositoryProblems } from "../review/review-text.ts";
import { Select } from "../select.tsx";
import { nameOf, noRepository, useAddRepository, type useLaunchRepository } from "./launch-repository.tsx";
import { Button } from "../ui/button.tsx";

interface Props {
  choice: ReturnType<typeof useLaunchRepository>;
  /** The goal gets the focus back after each choice, so writing can go on. */
  onChosen: () => void;
}

const unchosen = (label: string) => ({ value: "", label, disabled: true });

/** What stands below the goal: only what has to be chosen or known before the start. */
export function InlineSetup({ project, choice, onChosen }: Props & { project: Project }) {
  const { repositories, repository, base, branch, targets, target, hasChosenStart, setChosenId, choose } = choice;
  const { add, problem } = useAddRepository(project.id, onChosen);
  if (repositories.length === 0) {
    return (
      <div className="inline-setup">
        <Button type="button" className="outline" workingText={<><Icon name="repository" /> Choose repository</>} onClick={add}>
          <Icon name="repository" /> Choose repository…
        </Button>
        <p role={problem ? "alert" : undefined}>{problem || noRepository}</p>
      </div>
    );
  }

  const hasMany = repositories.length > 1;
  // With one repository, the work goes back to where it starts, unless the settings or the person say otherwise.
  const showsTarget = base && branch && (hasMany || hasChosenStart || target !== branch);
  const notes = repository ? [base?.setupCommand && `Setup command · ${base.setupCommand}`, project.autoPermissions && "Automatic permissions enabled."].filter(Boolean) : [];
  if (!hasMany && !showsTarget && notes.length === 0) return null;
  return (
    <div className="inline-setup">
      {hasMany && (
        <Select
          label="Repository"
          compact={{}}
          value={repository?.id ?? ""}
          options={[...(repository ? [] : [unchosen("Choose repository…")]), ...repositories.map((option) => ({ value: option.id, label: nameOf(option, repositories), description: option.path }))]}
          onChange={(id) => {
            setChosenId(id);
            onChosen();
          }}
        />
      )}
      {hasMany && <StartingBranch choice={choice} onChosen={onChosen} />}
      {showsTarget && (
        <span>
          Merge into
          <Select
            label="Merge into"
            compact={{}}
            value={target?.ref ?? ""}
            options={[...(target ? [] : [unchosen("Choose branch…")]), ...targets.map(({ ref, name }) => ({ value: ref, label: name }))]}
            onChange={(destination) => {
              choose({ destination });
              onChosen();
            }}
          />
        </span>
      )}
      {notes.length > 0 && <p>{notes.join(" · ")}</p>}
    </div>
  );
}

/** Beside the model for a project with one repository, and beside the repository when there are several. */
export function StartingBranch({ choice: { repository, look, base, branch, choose }, onChosen }: Props) {
  // Its place is taken from the start, so nothing moves when the branches arrive.
  if (!repository || look?.status === "rejected" || base?.branches.length === 0) return null;
  return (
    <span className="starting-branch opal-row" title="Starting branch for a separate worktree">
      <Opal waiting={!base} label="Checking branches" />
      <Icon name="branch" small />
      <Select
        label="Starting branch"
        compact={{}}
        disabled={!base}
        value={branch?.ref ?? ""}
        options={[...(branch ? [] : [unchosen(base ? "Choose branch…" : "")]), ...(base?.branches ?? []).map(({ ref, name, subject }) => ({ value: ref, label: name, description: subject }))]}
        onChange={(start) => {
          choose({ start });
          onChosen();
        }}
      />
    </span>
  );
}

/** What is wrong with the repository. Choices that are only missing say so themselves. */
export function explainRepository({ look, base, missingRef }: Props["choice"]) {
  if (look?.status === "rejected") return repositoryProblems[look.reason];
  if (base?.branches.length === 0) return "This repository has no commit on a local branch yet. Commit something first.";
  if (missingRef !== null) return `The local branch ${branchNameOf(missingRef)} is no longer available. Choose where to start.`;
  return "";
}
