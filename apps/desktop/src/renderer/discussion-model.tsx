import { thinkingLevelsFor, type AgentCatalog, type AgentDefault, type AgentSelection, type ModelRef } from "@octave/contracts";
import { ModelPicker } from "./model-picker.tsx";
import { Select } from "./select.tsx";

interface Props {
  catalog: AgentCatalog;
  pins: ModelRef[];
  preferred: AgentDefault;
  /** Without one, the default of the project applies. */
  choice: AgentSelection | undefined;
  onChange: (choice: AgentSelection | undefined) => void;
}

export function DiscussionModel({ catalog, pins, preferred, choice, onChange }: Props) {
  const selection = choice ?? preferred;
  const backend = catalog.backends.find(({ id }) => id === selection?.backendId);
  const levels = backend && selection ? thinkingLevelsFor(backend, selection.modelId) : [];
  const thinking = selection?.thinkingId ?? (selection?.modelId === null ? backend?.defaults.thinkingId : null);
  return (
    <>
      <ModelPicker
        label="Model"
        catalog={catalog}
        pins={pins}
        value={choice ?? null}
        projectDefault={{ agent: preferred, isChosen: choice === undefined, onChoose: () => onChange(undefined) }}
        onChange={({ backendId, modelId }) => {
          const source = catalog.backends.find(({ id }) => id === backendId)!;
          const kept = thinkingLevelsFor(source, modelId).find(({ id }) => id === selection?.thinkingId);
          onChange({ backendId, modelId, thinkingId: kept?.id ?? null });
        }}
      />
      {selection && levels.length > 0 && (
        <Select
          label="Thinking level"
          compact={{ text: levels.find(({ id }) => id === thinking)?.name ?? "Default", shortcut: "L" }}
          value={selection.thinkingId ?? ""}
          options={[{ value: "", label: "Default" }, ...levels.map(({ id, name }) => ({ value: id, label: name }))]}
          onChange={(value) => onChange({ ...selection, thinkingId: value || null })}
        />
      )}
    </>
  );
}
