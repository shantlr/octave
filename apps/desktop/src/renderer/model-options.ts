import { offeredAgents, thinkingLevelsFor, type AgentBackend, type AgentCatalog, type AgentDefault, type AgentSelection, type ModelRef, type UnavailableReason } from "@octave/contracts";

/** One line of the model picker. Without a model, the backend decides. */
export interface ModelOption {
  backendId: string;
  modelId: string | null;
  name: string;
  source: string;
  disabled: boolean;
  /** Only a model that a backend offers by name can be pinned. */
  isPinnable: boolean;
}

interface ModelOptions {
  pinned: ModelOption[];
  /** The chosen model when it would otherwise be out of sight. */
  current: ModelOption | undefined;
  /** Everything that is not shown above, by provider. */
  groups: { backendId: string; name: string; options: ModelOption[] }[];
}

export const isSameModel = (a: Pick<ModelOption, "backendId" | "modelId">, b: Pick<ModelOption, "backendId" | "modelId">) => a.backendId === b.backendId && a.modelId === b.modelId;

export function modelName({ backends }: AgentCatalog, agent: AgentDefault) {
  if (!agent) return undefined;
  const backend = backends.find(({ id }) => id === agent.backendId);
  const model = backend?.models.find(({ id }) => id === (agent.modelId ?? backend.defaults.modelId));
  // Before the first answer, a model without a name is only one that nobody has named yet.
  const isAsked = backend && backend.availability.status !== "unchecked" && backend.availability.status !== "checking";
  return model?.name ?? (isAsked ? agent.modelId : null) ?? backend?.name ?? agent.backendId;
}

const unavailable: Record<UnavailableReason, string> = {
  "not-installed": "not installed",
  "signed-out": "signed out",
  "billing-unclear": "billing unclear",
  "start-failed": "did not start",
  "start-timeout": "did not start in time",
};

/** Why no list offers this choice any more. It was made before its agent or its model went away. */
export function choiceNote({ backends }: AgentCatalog, { backendId, modelId }: Pick<ModelOption, "backendId" | "modelId">) {
  const backend = backends.find(({ id }) => id === backendId);
  if (!backend) return "no longer offered";
  if (backend.isOff) return "turned off";
  if (backend.availability.status === "unavailable") return unavailable[backend.availability.reason];
  // An agent that was not asked yet has not said that the model is gone.
  return backend.availability.status === "available" && modelId !== null && !backend.models.some(({ id }) => id === modelId) ? "no longer offered" : undefined;
}

/** A default as the lists name it: "Claude", or "Opus (turned off)". */
export function defaultName(catalog: AgentCatalog, agent: AgentDefault) {
  if (!agent) return undefined;
  const note = choiceNote(catalog, agent);
  return `${isClaudeDefault(catalog, agent) ? "Claude" : modelName(catalog, agent)}${note ? ` (${note})` : ""}`;
}

/** Keeps the thinking level where the new model offers it as well. */
export function withModel({ backends }: AgentCatalog, { backendId, modelId }: Pick<ModelOption, "backendId" | "modelId">, thinkingId: string | null): AgentSelection {
  const backend = backends.find(({ id }) => id === backendId);
  const isKept = backend !== undefined && thinkingLevelsFor(backend, modelId).some(({ id }) => id === thinkingId);
  return { backendId, modelId, thinkingId: isKept ? thinkingId : null };
}

/** Whether this ends up at the model that Claude itself offers as its default, chosen by name or because no model was chosen. */
export function isClaudeDefault({ backends }: AgentCatalog, agent: AgentDefault) {
  if (agent?.backendId !== "claude-code") return false;
  return (agent.modelId ?? backends.find(({ id }) => id === agent.backendId)?.defaults.modelId) === "default";
}

/** Each model appears once, and only those of agents that are ready and turned on. A pin for a model that nobody offers now is left out, and comes back with its model. */
export function modelOptions(catalog: AgentCatalog, pins: ModelRef[], chosen: AgentDefault): ModelOptions {
  const groups = offeredAgents(catalog).map(({ id: backendId, name: source, models }) => {
    const shared = { backendId, source, disabled: false };
    return {
      backendId,
      name: source,
      options: [
        { ...shared, modelId: null, name: source + (models.length ? " default" : ""), isPinnable: false },
        ...models.map(({ id, name }) => ({ ...shared, modelId: id, name, isPinnable: true })),
      ] satisfies ModelOption[],
    };
  });
  const offered = groups.flatMap(({ options }) => options);
  const pinned = pins.flatMap((pin) => offered.find((option) => isSameModel(option, pin)) ?? []);
  const found = chosen && offered.find((option) => isSameModel(option, chosen));
  const isInView = found && (pinned.length === 0 || pinned.includes(found));
  const current = !chosen || isInView ? undefined : (found ?? missing(catalog, chosen));
  const shown = new Set([...pinned, current]);
  return {
    pinned,
    current,
    groups: groups.map((group) => ({ ...group, options: group.options.filter((option) => !shown.has(option)) })).filter(({ options }) => options.length > 0),
  };
}

/**
 * The pinned model that comes after the one in use, and after the last the first again. Models that cannot be used are skipped.
 * Without a pin that can be used there is none.
 * `pins` also has those that nobody offers now, because the one in use can be among them. `pinned` has the others.
 */
export function nextPinned({ backends }: AgentCatalog, pins: ModelRef[], pinned: ModelOption[], agent: AgentDefault) {
  // An agent without a model uses its own default, which can be pinned by name.
  const modelId = agent && (agent.modelId ?? backends.find(({ id }) => id === agent.backendId)?.defaults.modelId ?? null);
  // Not found is -1, so everything comes after it.
  const index = agent ? pins.findIndex((pin) => isSameModel(pin, { backendId: agent.backendId, modelId })) : -1;
  for (const pin of [...pins.slice(index + 1), ...pins.slice(0, index + 1)]) {
    const option = pinned.find((candidate) => isSameModel(candidate, pin));
    if (option) return option;
  }
  return undefined;
}

function missing(catalog: AgentCatalog, { backendId, modelId }: AgentSelection): ModelOption {
  const backend: AgentBackend | undefined = catalog.backends.find(({ id }) => id === backendId);
  const model = backend?.models.find(({ id }) => id === modelId);
  const note = choiceNote(catalog, { backendId, modelId });
  return { backendId, modelId, name: (model?.name ?? modelId ?? backend?.name ?? backendId) + (note ? ` (${note})` : ""), source: backend?.name ?? "", disabled: true, isPinnable: false };
}
