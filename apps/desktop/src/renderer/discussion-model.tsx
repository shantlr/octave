import { thinkingLevelsFor, type AgentCatalog, type AgentDefault } from "@octave/contracts";
import { Select } from "./select.tsx";

interface Props {
  catalog: AgentCatalog;
  preferred: AgentDefault;
  choice: AgentDefault | undefined;
  onChange: (choice: AgentDefault | undefined) => void;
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
      <Select
        label="Model"
        compact={{ text: name(selection) ?? "Choose model", shortcut: "M" }}
        value={choice === undefined ? "default" : String(index)}
        options={[
          { value: "default", label: `Project default · ${name(preferred) ?? "Choose later"}` },
          ...catalog.backends.map((source) => ({
            label: source.name,
            disabled: source.availability.status !== "available",
            options: models.flatMap((model, i) => (model.source === source ? { value: String(i), label: model.label } : [])),
          })),
          { value: "-1", label: "Choose later" },
        ]}
        onChange={pick}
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
