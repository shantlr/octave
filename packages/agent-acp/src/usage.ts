import type { IdleStateUpdate, UsageUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { RunUsage } from "@octave/contracts";

type Counts = Record<string, unknown>;
const object = (value: unknown) => (typeof value === "object" && value !== null ? (value as Counts) : {});
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** Both adapters add the tokens of a turn to its end, for each model that was used. */
export function readUsage(end: IdleStateUpdate, costUsd: number | null): RunUsage {
  const models = object(object(end._meta)["quota"])["model_usage"];
  const counts = (Array.isArray(models) ? models : []).map((model) => object(object(model)["token_count"]));
  const sum = (name: string) => {
    const values = counts.map((entry) => count(entry[name])).filter((value) => value !== null);
    return values.length === 0 ? null : values.reduce((total, value) => total + value, 0);
  };
  return { totalTokens: sum("totalTokens"), inputTokens: sum("inputTokens"), cachedTokens: sum("cachedInputTokens"), outputTokens: sum("outputTokens"), costUsd };
}

/**
 * Estimates the tokens of a turn while it runs, because the real number only comes at its end.
 * The agents report how full their context is, and each model call reads all of it. A tool call sits between two of them.
 */
export class TokenEstimate {
  #finished = 0;
  #current = 0;

  get total() {
    return this.#finished + this.#current;
  }

  contextFilled({ used }: UsageUpdate) {
    this.#current = Math.max(this.#current, used ?? 0);
  }

  toolFinished() {
    this.#finished += this.#current;
    this.#current = 0;
  }
}
