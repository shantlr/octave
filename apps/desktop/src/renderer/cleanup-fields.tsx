import { cleanupKinds, cleanupWaits, type CleanupKind, type CleanupOverride, type CleanupTiming, type CleanupWait } from "@octave/contracts";
import { useId } from "react";
import { Select } from "./select.tsx";
import { Switch } from "./ui/switch.tsx";

const labels: Record<CleanupKind, string> = { discussions: "Compress closed discussions", branches: "Delete merged branches" };
const hints: Record<CleanupKind, string> = {
  discussions: "Reopening restores their files automatically.",
  branches: "Only branches that Octave created, once their worktree is removed.",
};
const waits: Record<CleanupWait, string> = { "24h": "After 24 hours", "7d": "After 7 days", "30d": "After 30 days", never: "Never" };
const options = cleanupWaits.map((value) => ({ value, label: waits[value] }));

export function CleanupFields({ timing, disabled, onChange }: { timing: CleanupTiming; disabled: boolean; onChange: (kind: CleanupKind, wait: CleanupWait) => void }) {
  return cleanupKinds.map((kind) => (
    <Select key={kind} label={labels[kind]} hint={hints[kind]} options={options} value={timing[kind]} disabled={disabled} onChange={(value) => onChange(kind, value as CleanupWait)} />
  ));
}

interface DroppedFieldProps {
  wait: CleanupWait;
  /** A project deletes branches although the others keep theirs. */
  hasProjectTiming: boolean;
  isIncluded: boolean;
  disabled: boolean;
  onChange: (isIncluded: boolean) => void;
}

/** Dropped implementations wait as long as merged branches do. Without a waiting time there is nothing to choose, and the choice is kept. */
export function DroppedField({ wait, hasProjectTiming, isIncluded, disabled, onChange }: DroppedFieldProps) {
  const id = useId();
  const label = "Include dropped implementations";
  const hint = wait === "never"
    ? `Branch cleanup is set to Never. Dropped worktrees and branches are kept${hasProjectTiming ? ", except in projects with their own timing" : ""}.`
    : `Permanently delete the worktree and local branch ${waits[wait].slice("After ".length)} after the discussion closes, including unmerged commits and uncommitted files.`;
  return (
    <label className="field" htmlFor={id}>
      <span>
        {label}<small id={`${id}-hint`}>{hint}</small>
      </span>
      <Switch id={id} label={label} describedBy={`${id}-hint`} isOn={isIncluded} disabled={disabled || wait === "never"} onToggle={() => onChange(!isIncluded)} />
    </label>
  );
}

/** For one project. `null` follows the choice for all projects. */
export function CleanupOverrideFields({ override, timing, onChange }: { override: CleanupOverride | undefined; timing: CleanupTiming; onChange: (kind: CleanupKind, wait: CleanupWait | null) => void }) {
  return cleanupKinds.map((kind) => (
    <Select
      key={kind}
      label={labels[kind]}
      hint={override?.[kind] ? "Set for this project" : "Follows Storage settings"}
      options={[{ value: "", label: `Global default · ${waits[timing[kind]]}` }, ...options]}
      value={override?.[kind] ?? ""}
      onChange={(value) => onChange(kind, value === "" ? null : (value as CleanupWait))}
    />
  ));
}
