import { thinkingLevelsFor, type AgentCatalog, type AgentSelection, type ModelRef } from "@octave/contracts";
import type { ReactNode } from "react";
import { Icon } from "../controls.tsx";
import { ModelPicker } from "../model-picker.tsx";
import { Select } from "../select.tsx";

export function Settings({ catalog, pins, agent, disabled, choose, auto, permissions, children }: {
  catalog: AgentCatalog; pins: ModelRef[]; agent: AgentSelection | null; disabled: boolean; choose: (agent: AgentSelection) => void;
  auto: boolean; permissions: (auto: boolean) => void;
  /** Further choices in the same row. */
  children?: ReactNode;
}) {
  const backend = catalog.backends.find((item) => item.id === agent?.backendId);
  const levels = backend ? thinkingLevelsFor(backend, agent?.modelId ?? null) : [];
  const level = levels.find((item) => item.id === (agent?.thinkingId ?? (agent?.modelId ? null : backend?.defaults.thinkingId)));
  return <section aria-label="Implementation settings">
    <ModelPicker
      label="Implementation model"
      shortcut
      icon={<Icon name="agents" />}
      catalog={catalog}
      pins={pins}
      value={agent}
      disabled={disabled}
      onChange={(model) => choose({ ...model, thinkingId: null })}
    />
    {agent && levels.length > 0 && <Select
      label="Thinking"
      compact={{ icon: <Icon name="level" />, text: level?.name ?? "Default" }}
      disabled={disabled}
      value={agent.thinkingId ?? ""}
      options={[{ value: "", label: "Default" }, ...levels.map(({ id, name }) => ({ value: id, label: name }))]}
      onChange={(value) => choose({ ...agent, thinkingId: value || null })}
    />}
    <Select
      label="Project permissions"
      compact={{ icon: <Icon name="shield" /> }}
      showDescriptions
      disabled={disabled}
      value={auto ? "auto" : "ask"}
      options={[{ value: "ask", label: "Standard" }, { value: "auto", label: "Auto", description: "Allow actions without asking across this project" }]}
      onChange={(value) => permissions(value === "auto")}
    />
    {children}
  </section>;
}
