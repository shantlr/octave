import { thinkingLevelsFor, type AgentCatalog, type AgentSelection } from "@octave/contracts";
import { Select } from "./select.tsx";

interface Props {
  catalog: AgentCatalog;
  agent: AgentSelection;
  /** In a row of buttons, instead of a labelled field. */
  compact?: boolean;
  /** Only in a dialog that passes the key on to its pickers. */
  shortcut?: boolean;
  disabled?: boolean;
  onChange: (thinkingId: string | null) => void;
}

/** Nothing when there is nothing to adjust. A saved level that disappeared stays visible until it is replaced. */
export function ThinkingLevel({ catalog, agent: { backendId, modelId, thinkingId }, compact = false, shortcut = false, disabled = false, onChange }: Props) {
  const backend = catalog.backends.find(({ id }) => id === backendId);
  // Claude offers a "Default" of its own, which would stand in the list twice.
  const levels = (backend ? thinkingLevelsFor(backend, modelId) : []).filter(({ id, name }) => name !== "Default" || id === thinkingId);
  const isMissing = thinkingId !== null && !levels.some(({ id }) => id === thinkingId);
  if (levels.length === 0 && !isMissing) return null;

  // An agent that cannot be asked now has not said that the level is gone.
  const missingName = `${thinkingId}${!backend || backend.availability.status === "available" ? " (no longer offered)" : ""}`;
  const usual = modelId === null ? levels.find(({ id }) => id === backend?.defaults.thinkingId)?.name : undefined;
  const text = isMissing ? missingName : (levels.find(({ id }) => id === thinkingId)?.name ?? usual ?? "Default");
  return (
    <Select
      label="Thinking level"
      {...(compact && { compact: { text, ...(shortcut && { shortcut: "L" }) } })}
      disabled={disabled}
      value={thinkingId ?? ""}
      options={[
        { value: "", label: usual && !compact ? `Default (${usual})` : "Default" },
        ...levels.map(({ id, name, description }) => ({ value: id, label: name, description })),
        ...(isMissing ? [{ value: thinkingId, label: missingName }] : []),
      ]}
      onChange={(chosen) => onChange(chosen || null)}
    />
  );
}
