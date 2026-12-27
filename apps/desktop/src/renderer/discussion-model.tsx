import { thinkingLevelsFor, type AgentCatalog, type AgentDefault } from "@octave/contracts";
import type { ReactNode } from "react";
import { Icon } from "./controls.tsx";
import { isMac } from "./shortcuts.ts";

interface Props {
  catalog: AgentCatalog;
  preferred: AgentDefault;
  choice: AgentDefault | undefined;
  onChange: (choice: AgentDefault | undefined) => void;
}

function Picker({ label, letter, text, value, onChange, children }: {
  label: string;
  letter: string;
  text: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  const hint = (isMac ? "⌘⇧" : "Ctrl+Shift+") + letter;
  return (
    <label title={label + " (" + hint + ")"}>
      <strong>{text}</strong><Icon name="down" /><kbd>{hint}</kbd>
      <select aria-label={label} data-shortcut={letter} aria-keyshortcuts={isMac ? "Meta+Shift+" + letter : "Control+Shift+" + letter}
        value={value} onChange={(event) => onChange(event.target.value)}>
        {children}
      </select>
    </label>
  );
}

export function DiscussionModel({ catalog, preferred, choice, onChange }: Props) {
  const selection = choice === undefined ? preferred : choice;
  const backend = catalog.backends.find(({ id }) => id === selection?.backendId);
  const levels = backend && selection ? thinkingLevelsFor(backend, selection.modelId) : [];
  const thinking = selection?.thinkingId ?? (selection?.modelId === null ? backend?.defaults.thinkingId : null);
  const name = (agent: AgentDefault) => {
    const source = catalog.backends.find(({ id }) => id === agent?.backendId);
    return source?.models.find(({ id }) => id === (agent?.modelId ?? source.defaults.modelId))?.name ?? source?.name;
  };
  const models = catalog.backends.flatMap((source) => [
    { source, id: null, label: source.name + (source.models.length ? " default" : "") },
    ...source.models.map(({ id, name }) => ({ source, id, label: name })),
  ]);
  const index = models.findIndex(({ source, id }) => source.id === choice?.backendId && id === choice.modelId);
  function pick(value: string) {
    if (value === "default") return onChange(undefined);
    const model = models[Number(value)];
    if (!model) return onChange(null);
    const kept = thinkingLevelsFor(model.source, model.id).find(({ id }) => id === selection?.thinkingId);
    onChange({ backendId: model.source.id, modelId: model.id, thinkingId: kept?.id ?? null });
  }
  return (
    <>
      <Picker label="Model" letter="M" text={name(selection) ?? "Choose model"} value={choice === undefined ? "default" : String(index)} onChange={pick}>
        <option value="default">Project default · {name(preferred) ?? "Choose later"}</option>
        {catalog.backends.map((source) => (
          <optgroup key={source.id} label={source.name} disabled={source.availability.status !== "available"}>
            {models.map((model, i) => model.source === source && <option key={i} value={i}>{model.label}</option>)}
          </optgroup>
        ))}
        <option value="-1">Choose later</option>
      </Picker>
      {selection && levels.length > 0 && (
        <Picker label="Thinking level" letter="L" text={levels.find(({ id }) => id === thinking)?.name ?? "Default"}
          value={selection.thinkingId ?? ""} onChange={(value) => onChange({ ...selection, thinkingId: value || null })}>
          <option value="">Default</option>
          {levels.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Picker>
      )}
    </>
  );
}
