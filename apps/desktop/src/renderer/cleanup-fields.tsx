import { cleanupKinds, cleanupWaits, type CleanupKind, type CleanupOverride, type CleanupTiming, type CleanupWait } from "@octave/contracts";
import { Select } from "./select.tsx";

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
