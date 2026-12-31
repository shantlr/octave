import { useState } from "react";
import { effectiveRunner, type RunnerPreference } from "@octave/contracts";
import { Icon } from "./controls.tsx";
import { Select } from "./select.tsx";
import type { WorkspaceData } from "./workspace-state.ts";
import "./runner-choice.css";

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

const notes: Record<Mode, string> = {
  discussion: "The runner receives committed history for reading. Brief and Studio edits sync with this Mac.",
  implementation: "The runner receives the selected commit and its history. Setup, edits and tests run there.",
};

interface LaunchRunnerOptions {
  compact?: boolean;
  /** Chosen in an earlier step of the same launch. It holds for every project until another one is chosen here. */
  initial?: string | undefined;
}

/** Where one launch runs. The defaults in Settings stay as they are. */
export function useLaunchRunner(workspace: WorkspaceData, projectId: string, mode: Mode, disabled: boolean, { compact = false, initial }: LaunchRunnerOptions = {}) {
  const [choices, set] = useState<Record<string, string>>({});
  const key = mode + "/" + projectId;
  /** Undefined while the default applies. */
  const chosen = choices[key] ?? initial;
  const inherited = effectiveRunner(workspace.runnerPreferences, projectId, mode);
  const runner = chosen ?? inherited;
  const machines = options(workspace);
  const machine = machines.find(item => item.value === runner);
  const problem = runner === "local" ? "" : !machine || machine.disabled ? "This runner is disabled. Choose another runner." :
    mode === "implementation" ? "" :
    workspace.repositories.filter(repo => repo.projectId === projectId).length !== 1 ?
      "Remote discussions need one Git repository. Check Project Settings or choose This Mac." : "";
  const note = problem || runner === "local" ? "" : notes[mode];
  const picker = <Select label="Runner" value={runner} disabled={disabled}
    options={machines.map(item => ({
      ...item, ...(item.value === inherited && { badge: "Default" }), ...(item.disabled && { description: "Disabled in Settings" }),
    }))}
    {...(compact ? { compact: { icon: <Icon name="runner" />, text: machine?.label ?? "Unavailable", namesChoice: true, shortcut: "E", switches: true, showHeading: true } } : {})}
    onChange={value => set(previous => ({ ...previous, [key]: value }))} />;
  return { picker, problem, note, runner, chosen };
}
