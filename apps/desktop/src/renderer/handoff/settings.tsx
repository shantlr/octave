import { thinkingLevelsFor, type AgentCatalog, type AgentSelection } from "@octave/contracts";
import { Select } from "../select.tsx";

const icon = (path: string) => <svg aria-hidden width="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d={path} /></svg>;

export function Settings({ catalog, agent, disabled, choose, auto, permissions }: {
  catalog: AgentCatalog; agent: AgentSelection | null; disabled: boolean; choose: (agent: AgentSelection) => void;
  auto: boolean; permissions: (auto: boolean) => void;
}) {
  const backend = catalog.backends.find((item) => item.id === agent?.backendId);
  const levels = backend ? thinkingLevelsFor(backend, agent?.modelId ?? null) : [];
  const model = backend?.models.find((item) => item.id === (agent?.modelId ?? backend.defaults.modelId));
  const level = levels.find((item) => item.id === (agent?.thinkingId ?? (agent?.modelId ? null : backend?.defaults.thinkingId)));
  const models = catalog.backends.flatMap(({ id, name, models }) => [{ id: null, name: name + " default" }, ...models].map((item) => ({ ...item, backendId: id })));
  const index = models.findIndex((item) => item.backendId === agent?.backendId && item.id === agent.modelId);
  return <section aria-label="Implementation settings">
    <Select
      label="Implementation model"
      compact={{ icon: icon("M10 2l8 4.5v7L10 18l-8-4.5v-7zM2 6.5l8 4.5 8-4.5M10 11v7"), text: model?.name ?? backend?.name ?? "Choose model" }}
      disabled={disabled}
      value={String(index)}
      options={[
        ...(index < 0 ? [{ value: "-1", label: "Choose model", disabled: true }] : []),
        ...catalog.backends.map(({ id, name, availability }) => ({
          label: name,
          disabled: availability.status === "unavailable",
          options: models.flatMap((option, i) => (option.backendId === id ? { value: String(i), label: option.name } : [])),
        })),
      ]}
      onChange={(value) => {
        const item = models[Number(value)]!;
        choose({ backendId: item.backendId, modelId: item.id, thinkingId: null });
      }}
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
      options={[{ value: "ask", label: "Ask" }, { value: "auto", label: "Auto", description: "Allow actions without asking across this project" }]}
      onChange={(value) => permissions(value === "auto")}
    />
  </section>;
}
