import { thinkingLevelsFor, type AgentCatalog, type AgentSelection } from "@octave/contracts";
import type { ReactNode } from "react";
import { Icon } from "../controls.tsx";

function Choice({ label, value, text, path, children, change }: { label: string; value: string; text: string; path: string; children: ReactNode; change: (value: string) => void }) {
  return <label title={label}>
    <svg aria-hidden width="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d={path} /></svg>
    <b>{text}</b><Icon name="down" />
    <select aria-label={label} value={value} onChange={(event) => change(event.target.value)}>{children}</select>
  </label>;
}

export function Settings({ catalog, agent, choose, auto, permissions }: {
  catalog: AgentCatalog; agent: AgentSelection | null; choose: (agent: AgentSelection) => void;
  auto: boolean; permissions: (auto: boolean) => void;
}) {
  const backend = catalog.backends.find((item) => item.id === agent?.backendId);
  const levels = backend ? thinkingLevelsFor(backend, agent?.modelId ?? null) : [];
  const model = backend?.models.find((item) => item.id === (agent?.modelId ?? backend.defaults.modelId));
  const level = levels.find((item) => item.id === (agent?.thinkingId ?? (agent?.modelId ? null : backend?.defaults.thinkingId)));
  const models = catalog.backends.flatMap(({ id, name, models }) => [{ id: null, name: name + " default" }, ...models].map((item) => ({ ...item, backendId: id })));
  const index = models.findIndex((item) => item.backendId === agent?.backendId && item.id === agent.modelId);
  return <section aria-label="Implementation settings">
    <Choice label="Implementation model" path="M10 2l8 4.5v7L10 18l-8-4.5v-7zM2 6.5l8 4.5 8-4.5M10 11v7" text={model?.name ?? backend?.name ?? "Choose model"} value={String(index)} change={(value) => {
      const item = models[Number(value)]!;
      choose({ backendId: item.backendId, modelId: item.id, thinkingId: null });
    }}>
      {index < 0 && <option disabled value="-1">Choose model</option>}
      {catalog.backends.map((item) => <optgroup key={item.id} label={item.name} disabled={item.availability.status === "unavailable"}>
        {models.map((option, i) => option.backendId === item.id && <option key={i} value={i}>{option.name}</option>)}
      </optgroup>)}
    </Choice>
    {agent && levels.length > 0 && <Choice label="Thinking" path="M4 16v-4M10 16V8M16 16V4" value={agent.thinkingId ?? ""} text={level?.name ?? "Default"} change={(value) => choose({ ...agent, thinkingId: value || null })}>
      <option value="">Default</option>
      {levels.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </Choice>}
    <Choice label="Project permissions" path="M10 2l7 3v5q0 5-7 8-7-3-7-8V5z" value={auto ? "auto" : "ask"} text={auto ? "Auto" : "Ask"} change={(value) => permissions(value === "auto")}>
      <option value="ask">Ask</option><option value="auto">Auto · allow actions without asking across this project</option>
    </Choice>
  </section>;
}
