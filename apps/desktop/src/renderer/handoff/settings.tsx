import { thinkingLevelsFor, type AgentCatalog, type AgentSelection, type ModelRef } from "@octave/contracts";
import { ModelPicker } from "../model-picker.tsx";
import { Select } from "../select.tsx";

const icon = (path: string) => <svg aria-hidden width="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d={path} /></svg>;

export function Settings({ catalog, pins, agent, disabled, choose, auto, permissions }: {
  catalog: AgentCatalog; pins: ModelRef[]; agent: AgentSelection | null; disabled: boolean; choose: (agent: AgentSelection) => void;
  auto: boolean; permissions: (auto: boolean) => void;
}) {
  const backend = catalog.backends.find((item) => item.id === agent?.backendId);
  const levels = backend ? thinkingLevelsFor(backend, agent?.modelId ?? null) : [];
  const level = levels.find((item) => item.id === (agent?.thinkingId ?? (agent?.modelId ? null : backend?.defaults.thinkingId)));
  return <section aria-label="Implementation settings">
    <ModelPicker
      label="Implementation model"
      shortcut
      icon={icon("M10 2l8 4.5v7L10 18l-8-4.5v-7zM2 6.5l8 4.5 8-4.5M10 11v7")}
      catalog={catalog}
      pins={pins}
      value={agent}
      disabled={disabled}
      onChange={(model) => choose({ ...model, thinkingId: null })}
    />
    {agent && levels.length > 0 && <Select
      label="Thinking"
      compact={{ icon: icon("M4 16v-4M10 16V8M16 16V4"), text: level?.name ?? "Default" }}
      disabled={disabled}
      value={agent.thinkingId ?? ""}
      options={[{ value: "", label: "Default" }, ...levels.map(({ id, name }) => ({ value: id, label: name }))]}
      onChange={(value) => choose({ ...agent, thinkingId: value || null })}
    />}
    <Select
      label="Project permissions"
      compact={{ icon: icon("M10 2l7 3v5q0 5-7 8-7-3-7-8V5z") }}
      showDescriptions
      disabled={disabled}
      value={auto ? "auto" : "ask"}
      options={[{ value: "ask", label: "Standard" }, { value: "auto", label: "Auto", description: "Allow actions without asking across this project" }]}
      onChange={(value) => permissions(value === "auto")}
    />
  </section>;
}
