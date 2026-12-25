import type { TokenCategory } from "@octave/contracts";

/** Prices under LiteLLM's own names, in dollars per token. */
export interface ModelRates {
  provider: string;
  prices: Record<string, number>;
  /** Only when these are older than the rest, because a later file had a bad price for this model. */
  observedAt?: string;
}

export interface RateSnapshot {
  /** When Octave read the prices, which is not when a provider changed them. */
  observedAt: string;
  source: string;
  /** The license asks to keep this with every copy. */
  notice: string;
  models: Record<string, ModelRates>;
}

/** The rates that one run was priced with. They stay with the run, so a later price never changes it. */
export type RunRates = Pick<RateSnapshot, "observedAt" | "models">;

/** The API provider behind each backend. The same model can cost something else through a cloud reseller. */
const providers: Record<string, string> = { "claude-code": "anthropic", codex: "openai" };

const fields: Record<TokenCategory, string> = {
  input: "input_cost_per_token",
  cacheRead: "cache_read_input_token_cost",
  cacheWrite: "cache_creation_input_token_cost",
  output: "output_cost_per_token",
};
/** Standard prices only. Batch, flex and priority have names that end differently, and neither agent reports to use them. */
const pattern = new RegExp(`^(${Object.values(fields).join("|")})(?:_above_\\d+hr)?(?:_above_(\\d+)k_tokens)?$`);
/** Ten thousand dollars per million. Anything above is a price in another unit. */
const highestPrice = 0.01;

const object = (value: unknown) => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
const isPrice = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= highestPrice;

function isUsable({ prices }: ModelRates) {
  return Object.values(prices).every(isPrice) && [fields.input, fields.output].every((name) => (prices[name] ?? 0) > 0);
}

/**
 * Keeps the token prices of Anthropic and OpenAI from LiteLLM's file. A model with a price that cannot be right keeps its previous ones.
 * Throws when so much is missing that the file itself must be wrong, and the caller then keeps what it has.
 */
export function parseLiteLlm(text: string, { observedAt, source, notice }: Omit<RateSnapshot, "models">, previous?: RateSnapshot): RateSnapshot {
  const file = object(JSON.parse(text));
  if (!file) throw new Error("The price file is not a list of models");
  const models = Object.entries(file).flatMap(([id, value]): [string, ModelRates][] => {
    const { litellm_provider: provider, mode, ...rest } = object(value) ?? {};
    if (typeof provider !== "string" || !Object.values(providers).includes(provider) || (mode !== "chat" && mode !== "responses")) return [];
    const prices = Object.fromEntries(Object.entries(rest).filter(([name]) => pattern.test(name))) as Record<string, number>;
    return isUsable({ provider, prices }) ? [[id, { provider, prices }]] : [];
  });
  for (const provider of Object.values(providers)) {
    const known = Object.values(previous?.models ?? {}).filter((model) => model.provider === provider).length;
    const found = models.filter(([, model]) => model.provider === provider).length;
    if (found === 0 || found < known / 2) throw new Error("The price file lost most of its models");
  }
  const read = new Set(models.map(([id]) => id));
  const kept = Object.entries(previous?.models ?? {}).flatMap(([id, rates]): [string, ModelRates][] =>
    !read.has(id) && Object.hasOwn(file, id) ? [[id, { ...rates, observedAt: rates.observedAt ?? previous!.observedAt }]] : [],
  );
  return { observedAt, source, notice, models: Object.fromEntries([...models, ...kept]) };
}

/** Checks a stored copy again, because a file or a row can be damaged or come from another version. */
export function readSnapshot(value: unknown): RateSnapshot | undefined {
  const { observedAt, source, notice, models } = object(value) ?? {};
  const list = object(models);
  if (typeof observedAt !== "string" || Number.isNaN(Date.parse(observedAt)) || typeof source !== "string" || typeof notice !== "string" || !list) return undefined;
  const isValid = Object.values(list).every((model) => {
    const { provider, prices, observedAt: own } = object(model) ?? {};
    return (own === undefined || typeof own === "string") && typeof provider === "string" && object(prices) && isUsable({ provider, prices: prices as Record<string, number> });
  });
  return isValid ? { observedAt, source, notice, models: list as Record<string, ModelRates> } : undefined;
}

/** Only the exact name counts. `[1m]` is how Claude Code marks a large context window, not another model. */
export function findRates({ models }: Pick<RateSnapshot, "models">, backendId: string, modelId: string | null): ModelRates | undefined {
  const name = modelId?.replace(/\[1m\]$/, "");
  const rates = name !== undefined && Object.hasOwn(models, name) ? models[name] : undefined;
  return rates !== undefined && rates.provider === providers[backendId] ? rates : undefined;
}

/** What a run keeps: the date, and the rates of its own models. */
export function pickRates(snapshot: RateSnapshot, backendId: string, modelIds: (string | null)[]): RunRates {
  const found = modelIds.flatMap((id): [string, ModelRates][] => {
    const rates = findRates(snapshot, backendId, id);
    return rates ? [[id!.replace(/\[1m\]$/, ""), rates]] : [];
  });
  return { observedAt: snapshot.observedAt, models: Object.fromEntries(found) };
}

/** The lowest and highest price that can apply. `undefined` when the category has no standard price. */
export function priceOf({ prices }: ModelRates, category: TokenCategory, largestRequest: number): { low: number; high: number } | undefined {
  if (!Object.hasOwn(prices, fields[category])) return undefined;
  const possible = Object.entries(prices).flatMap(([name, price]) => {
    const [, field, thousands] = pattern.exec(name) ?? [];
    return field === fields[category] && (thousands === undefined || largestRequest > Number(thousands) * 1000) ? [price] : [];
  });
  return { low: Math.min(...possible), high: Math.max(...possible) };
}
