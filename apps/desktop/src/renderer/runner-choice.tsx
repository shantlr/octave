import { useState } from "react";
import { effectiveRunner, type RunnerPreference } from "@octave/contracts";
import { Icon } from "./controls.tsx";
import { Select } from "./select.tsx";
import type { WorkspaceData } from "./workspace-state.ts";

type Mode = RunnerPreference["mode"];

function options(workspace: WorkspaceData) {
  return [
    { value: "local", label: "This Mac", disabled: false },
    ...(workspace.runners ?? []).map(({ id, name, enabled }) => ({ value: id, label: name, disabled: !enabled })),
  ];
}

export function RunnerDefaults({ workspace, projectId = null, disabled = false }: {
  workspace: WorkspaceData; projectId?: string | null; disabled?: boolean;
}) {
  const [problem, report] = useState("");
  const [busy, save] = useState(false);
  const choices = options(workspace);
  async function change(mode: Mode, runner: string) {
    save(true);
    const result = await window.octave.preferRunner({ mode, projectId, runner }).catch(() => undefined);
    save(false);
    report(result?.status === "accepted" ? "" : "Could not save this runner. Check that it is enabled.");
  }
  return <>
    {(["discussion", "implementation"] as const).map(mode => {
      const global = effectiveRunner(workspace.runnerPreferences, null, mode);
      const inherited = choices.find(option => option.value === global)?.label;
      const project = workspace.runnerPreferences?.find(item => item.mode === mode && item.projectId === projectId);
      return <Select key={mode}
        label={mode === "discussion" ? "Discussion runner" : "Implementation runner"}
        hint={mode === "discussion" ? "For new Brainstorm discussions." : "For new implementations, including Handoff."}
        value={projectId ? project?.runner ?? "inherit" : global}
        options={projectId ? [{ value: "inherit", label: "Global default · " + inherited }, ...choices] : choices}
        disabled={disabled || busy} onChange={value => void change(mode, value)} />;
    })}
    {problem && <p role="alert">{problem}</p>}
  </>;
}

export function useLaunchRunner(workspace: WorkspaceData, projectId: string, mode: Mode, disabled: boolean, compact = false) {
  const [choices, set] = useState<Record<string, string>>({});
  const key = mode + "/" + projectId;
  const choice = choices[key] ?? "inherit";
  const inherited = effectiveRunner(workspace.runnerPreferences, projectId, mode);
  const runner = choice === "inherit" ? inherited : choice;
  const machines = options(workspace);
  const machine = machines.find(item => item.value === runner);
  const problem = runner === "local" ? "" : !machine || machine.disabled ? "This runner is disabled. Choose another runner." :
    mode === "implementation" ? "" :
    workspace.repositories.filter(repo => repo.projectId === projectId).length !== 1 ?
      "Remote discussions need one Git repository. Check Project Settings or choose This Mac." : "";
  const defaultName = machines.find(item => item.value === inherited)?.label ?? "Unavailable";
  const picker = <Select label="Runner" value={choice} disabled={disabled}
    options={[{ value: "inherit", label: "Default · " + defaultName }, ...machines]}
    {...(compact ? { compact: { icon: <Icon name="runner" />, text: machine?.label ?? "Unavailable", iconOnly: runner === "local", shortcut: "E", showHeading: true } } : {})}
    onChange={value => set(previous => ({ ...previous, [key]: value }))} />;
  return { picker, problem, runner };
}
