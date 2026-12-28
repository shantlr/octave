import type { IdleStateUpdate, UsageUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { ModelUsage, RunUsage } from "@octave/contracts";

type Counts = Record<string, unknown>;
const object = (value: unknown) => (typeof value === "object" && value !== null ? (value as Counts) : {});
const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

function readModel(entry: unknown): ModelUsage {
  const { model, token_count } = object(entry);
  const counts = object(token_count);
  // Claude Code and Codex name cache writes differently.
  const isClaude = "cachedWriteTokens" in counts;
  return {
    modelId: typeof model === "string" && model !== "" && model.length <= 200 ? model : null,
    inputTokens: count(counts["inputTokens"]),
    cachedTokens: count(counts["cachedInputTokens"]),
    cacheWriteTokens: count(counts[isClaude ? "cachedWriteTokens" : "cacheWriteInputTokens"]),
    outputTokens: count(counts["outputTokens"]),
    // Claude's adapter always sends 0 here, because it does not know. That is no zero.
    reasoningTokens: isClaude ? null : count(counts["reasoningOutputTokens"]),
    totalTokens: count(counts["totalTokens"]),
  };
}

/**
 * Both adapters add the tokens of a turn to its end, for each model that was used.
 * `answers` is how many the turn had. Claude Code can give several when a message arrives late, and then only reports the last one.
 */
export function readUsage(end: IdleStateUpdate, costUsd: number | null, answers = 1, earlier: ModelUsage[] = []): RunUsage {
  const reported = object(object(end._meta)["quota"])["model_usage"];
  const current = (Array.isArray(reported) ? reported : []).map(readModel);
  const models = [...earlier, ...current];
  const sum = (name: Exclude<keyof ModelUsage, "modelId">) => {
    const values = models.map((model) => model[name]).filter((value) => value !== null);
    return values.length === 0 ? null : values.reduce((total, value) => total + value, 0);
  };
  const hasCounts = models.some(({ modelId: _, ...counts }) => Object.values(counts).some((value) => value !== null));
  return { totalTokens: sum("totalTokens"), inputTokens: sum("inputTokens"), cachedTokens: sum("cachedTokens"), outputTokens: sum("outputTokens"), costUsd, models: hasCounts ? models : null, leftOut: answers > 1 || (earlier.length && !current.length) ? "earlier-answers" : null };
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
