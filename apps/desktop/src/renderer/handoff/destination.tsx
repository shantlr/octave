import { branchNameOf, maxSetupLength } from "@octave/contracts";
import { useId } from "react";
import { Icon } from "../controls.tsx";
import { describeEdits, nameOf, noRepository, useAddRepository } from "../implementation/launch-repository.tsx";
import { shortCommit } from "../implementation/words.ts";
import { Select } from "../select.tsx";
import { Button } from "../ui/button.tsx";
import { useSlow } from "../use-slow.ts";
import type { Launch } from "./use-launch.tsx";

/** Where the work starts, where it merges and where it happens. What a plan decided is only shown. */
export function Destination({ launch }: { launch: Launch }) {
  const { choice, locked, isMissing, isRemote, setup } = launch;
  const { repositories, repository, look, base, planned, fixed, branch, targets, target, refreshing, choose, setChosenId } = choice;
  const isChecking = useSlow(refreshing && !look);
  const isSettled = repositories.length === 1;
  // Another repository has another branch of this name.
  const canAdd = !planned?.repositoryId && (repositories.length === 0 || (isSettled && look?.status === "rejected"));
  const { add, problem } = useAddRepository(repository?.projectId ?? launch.projectId, setChosenId, repositories.filter(({ projectId }) => projectId === (repository?.projectId ?? launch.projectId)).map(({ path }) => path));
  const setupId = useId();
  const hasPlace = repository && base && (planned ? fixed && "base" in fixed : branch);
  return (
    <section className="destination" aria-label="Destination">
      <div className="route">
        <Icon name="branch" />
        {isSettled && <b className={isMissing.repository ? "missing" : undefined} title={repository!.path}>{repository!.name}</b>}
        {canAdd && <Button type="button" className="outline missing" disabled={locked} onClick={add}>{isSettled ? "Choose another…" : "Choose repository…"}</Button>}
        {repositories.length > 1 && <Select
          label="Repository"
          compact={{ text: repository ? nameOf(repository, repositories) : "Choose…", namesChoice: true, isMissing: isMissing.repository }}
          disabled={locked}
          value={repository?.id ?? ""}
          options={repositories.map((option) => ({ value: option.id, label: nameOf(option, repositories), description: option.path }))}
          onChange={setChosenId}
        />}
        {planned?.isShared || (planned && repository) ? <>
          <code className={isMissing.start ? "missing" : undefined}>{branchNameOf(planned.ref)}</code>
          {fixed && "base" in fixed && <small title={fixed.base.subject}>{planned.isNew ? "This Handoff creates it from main" : "Starts here and merges back"} · {shortCommit(fixed.base.commit)}</small>}
        </> : !repository ? <small>Then choose its branches</small> : base && base.branches.length > 0 && <>
          <small>from</small>
          <Select
            label="Start from"
            compact={{ text: branch?.name ?? "Choose…", namesChoice: true, isMissing: isMissing.start }}
            disabled={locked}
            value={branch?.ref ?? ""}
            options={base.branches.map(({ ref, name, commit, subject }) => ({ value: ref, label: name, description: `${shortCommit(commit)} · ${subject}` }))}
            onChange={(ref) => choose({ start: ref })}
          />
          <small>merges into</small>
          <Select
            label="Merge into"
            compact={{ text: target?.name ?? "Choose…", namesChoice: true, isMissing: isMissing.target || (isMissing.start && !target) }}
            disabled={locked}
            value={target?.ref ?? ""}
            options={targets.map(({ ref, name }) => ({ value: ref, label: name }))}
            onChange={(ref) => choose({ destination: ref })}
          />
        </>}
        {isChecking && <small role="status">Checking branches…</small>}
      </div>
      {problem ? <p role="alert">{problem}</p> : hasPlace ? <p>{isRemote ?
        "The runner receives the selected commit and its history. Setup, edits and tests run there. Local edits stay on this Mac." :
        describeEdits(base.editedFiles, repository.name)}</p>
      // Its place is kept, so the answer does not move the rest.
      : repositories.length === 0 && canAdd ? <p>{noRepository}</p> : repository && !look && <p aria-hidden>&nbsp;</p>}
      {setup.isShown && (setup.visible ? <div className="setup">
        <label htmlFor={setupId}>Setup command</label>
        <input id={setupId} autoFocus={setup.autoFocus} autoComplete="off" spellCheck={false} disabled={locked} maxLength={maxSetupLength} placeholder="pnpm install" title="Runs once in the new checkout before the agent starts, with the same rights as in your terminal. Leave it empty for none." value={setup.value} onChange={({ target }) => setup.edit(target.value)} />
      </div> : <div className="setup">
        {setup.offer}
        <button type="button" className="quiet add-setup" disabled={locked} onClick={setup.open}><Icon name="plus" small /> Setup command <small>optional</small></button>
      </div>)}
    </section>
  );
}
