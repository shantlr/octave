import type { AgentCatalog, AgentDefault, ModelRef } from "@octave/contracts";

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
  return backend?.models.find(({ id }) => id === (agent.modelId ?? backend.defaults.modelId))?.name ?? backend?.name ?? agent.backendId;
}

/** Each model appears once. A pin for a model that nobody offers now is left out, and comes back with its model. */
export function modelOptions({ backends }: AgentCatalog, pins: ModelRef[], chosen: AgentDefault): ModelOptions {
  const groups = backends.map(({ id: backendId, name: source, availability, models }) => {
    const shared = { backendId, source, disabled: availability.status === "unavailable" };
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
  const current = !chosen || isInView ? undefined : (found ?? missing(chosen, backends.find(({ id }) => id === chosen.backendId)));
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
 */
export function nextPinned({ backends }: AgentCatalog, pinned: ModelOption[], agent: AgentDefault) {
  // An agent without a model uses its own default, which can be pinned by name.
  const modelId = agent && (agent.modelId ?? backends.find(({ id }) => id === agent.backendId)?.defaults.modelId ?? null);
  // Not found is -1, so everything comes after it.
  const index = agent ? pinned.findIndex((option) => isSameModel(option, { backendId: agent.backendId, modelId })) : -1;
  return [...pinned.slice(index + 1), ...pinned.slice(0, index + 1)].find(({ disabled }) => !disabled);
}

function missing({ backendId, modelId }: NonNullable<AgentDefault>, backend: AgentCatalog["backends"][number] | undefined): ModelOption {
  // An agent that was not asked yet has not said that the model is gone.
  const isGone = !backend || backend.availability.status === "available";
  return { backendId, modelId, name: (modelId ?? backendId) + (isGone ? " (no longer offered)" : ""), source: backend?.name ?? "", disabled: true, isPinnable: false };
}
