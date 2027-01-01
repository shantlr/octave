import type { ModelPrice, ModelUsage, PriceGap, PriceRange, ReplyUsage, RunUsage, TokenCategory, UsageReport, UsageSource, UsageTotals } from "@octave/contracts";
import { findRates, priceOf, type RateSnapshot, type RunRates } from "./rates.ts";

/** One run as stored, with what is needed to tell its own share of a quote. */
export type StoredUsage = UsageRecord & { discussionId: string; startedMs: number | null };

export interface UsageRecord {
  runId: string;
  backendId: string;
  source: UsageSource | null;
  usage: RunUsage | null;
  rates: RunRates | null;
  /** `null` for a run without a session. */
  turnInSession: number | null;
  /** A message to the working agent started this run, so the same program went on and had counted every model before. */
  isFollowUp?: boolean;
  /** The quote of the turn before. `null` when it is missing, or lower than an earlier one and so no safe point to count from. */
  previousQuoteUsd: number | null;
}

function categoriesOf({ inputTokens, cachedTokens, cacheWriteTokens, outputTokens }: ModelUsage): [TokenCategory, number | null][] {
  return [["input", inputTokens], ["cacheRead", cachedTokens], ["cacheWrite", cacheWriteTokens], ["output", outputTokens]];
}

/** Tokens in the total that belong to no named category. Negative when the categories overlap. */
function unclassifiedOf(usage: ModelUsage) {
  return usage.totalTokens === null ? null : categoriesOf(usage).reduce((left, [, tokens]) => left - (tokens ?? 0), usage.totalTokens);
}

/** A missing category matters only while it could hold tokens. */
function isComplete(usage: ModelUsage) {
  const unclassified = unclassifiedOf(usage);
  return unclassified === null ? categoriesOf(usage).every(([, tokens]) => tokens !== null) : unclassified === 0;
}

function reportOf(usage: RunUsage | null, isWhole: boolean): UsageReport {
  if (!usage || [usage.totalTokens, usage.inputTokens, usage.cachedTokens, usage.outputTokens, usage.models].every((value) => value === null)) return "missing";
  if (!isWhole || !usage.models?.every(isComplete)) return "partial";
  return usage.models.every((model) => categoriesOf(model).every(([, tokens]) => !tokens)) ? "zero" : "complete";
}

export function priceModel(usage: ModelUsage, backendId: string, kept: RunRates | null, current: RateSnapshot): ModelPrice {
  const own = kept ? findRates(kept, backendId, usage.modelId) : undefined;
  const rates = own ?? findRates(current, backendId, usage.modelId);
  const unpriced = (gap: PriceGap): ModelPrice => ({ price: null, gaps: [gap], ratesObservedAt: null, isRetrospective: false });

  const categories = categoriesOf(usage);
  const unclassified = unclassifiedOf(usage);
  if (unclassified !== null && unclassified < 0) return unpriced({ reason: "counts-contradict", tokens: usage.totalTokens! });
  if (categories.every(([, tokens]) => !tokens) && isComplete(usage)) return { price: { lowUsd: 0, highUsd: 0 }, gaps: [], ratesObservedAt: null, isRetrospective: false };
  if (!rates) return unpriced({ reason: "model-not-listed", tokens: usage.totalTokens });

  const gaps: PriceGap[] = [];
  if (unclassified) gaps.push({ reason: "unclassified", tokens: unclassified });
  // A run can hold many requests, and only their sum is known. None of them can be larger than that.
  const isPromptKnown = categories.every(([category, tokens]) => tokens !== null || category === "output");
  const largestRequest = usage.totalTokens !== null ? usage.totalTokens - (usage.outputTokens ?? 0) : isPromptKnown ? usage.inputTokens! + usage.cachedTokens! + usage.cacheWriteTokens! : Infinity;
  let pricedTokens = 0;
  const price = { lowUsd: 0, highUsd: 0 };
  for (const [category, tokens] of categories) {
    if (tokens === null && unclassified === null) gaps.push({ reason: "count-missing", category, tokens: null });
    if (!tokens) continue;
    const perToken = priceOf(rates, category, largestRequest);
    if (!perToken) {
      gaps.push({ reason: "rate-missing", category, tokens });
      continue;
    }
    pricedTokens += tokens;
    price.lowUsd += tokens * perToken.low;
    price.highUsd += tokens * perToken.high;
  }
  return { price: pricedTokens > 0 ? price : null, gaps, ratesObservedAt: rates.observedAt ?? (own ? kept! : current).observedAt, isRetrospective: !own };
}

const add = (left: PriceRange, right: PriceRange): PriceRange => ({ lowUsd: left.lowUsd + right.lowUsd, highUsd: left.highUsd + right.highUsd });

export function describeReply({ runId, backendId, source, usage, rates, turnInSession, isFollowUp = false, previousQuoteUsd }: UsageRecord, current: RateSnapshot): ReplyUsage {
  const isLive = source === "live";
  // Every message starts the adapter again, and its first report after that leaves out all but the main conversation.
  const isResumedClaude = backendId === "claude-code" && turnInSession !== null && turnInSession > 1 && !isFollowUp;
  const leftOut: ReplyUsage["leftOut"] = [...(isResumedClaude ? ["other-models" as const] : []), ...(usage?.leftOut ? [usage.leftOut] : [])];
  const models = (usage?.models ?? []).map((model) => ({
    usage: model,
    unclassifiedTokens: unclassifiedOf(model),
    apiEquivalent: isLive ? priceModel(model, backendId, rates, current) : null,
  }));

  const prices = models.flatMap(({ apiEquivalent }) => (apiEquivalent?.price ? [apiEquivalent.price] : []));
  const price = prices.reduce(add, { lowUsd: 0, highUsd: 0 });
  const hasGaps = leftOut.length > 0 || models.length === 0 || models.some(({ apiEquivalent }) => !apiEquivalent || apiEquivalent.gaps.length > 0);
  // With gaps, nothing priced is not the same as free.
  const apiEquivalent: ReplyUsage["apiEquivalent"] = !isLive ? null : !hasGaps ? { status: "complete", price } : price.highUsd > 0 ? { status: "partial", price } : { status: "unknown" };

  // The recorded price of a replay was already counted when the real run took place.
  const sessionUsd = isLive ? (usage?.costUsd ?? null) : null;
  const before = turnInSession === 1 ? 0 : previousQuoteUsd;
  // A lower number than before means that the backend started to count anew.
  const replyUsd = sessionUsd !== null && turnInSession !== null && before !== null && sessionUsd >= before ? sessionUsd - before : null;

  return { runId, source, report: reportOf(usage, leftOut.length === 0), leftOut, totalTokens: usage?.totalTokens ?? null, models, apiEquivalent, providerQuote: sessionUsd === null ? null : { sessionUsd, replyUsd } };
}

/** Expects each run once. Leaves out everything that is not live. */
export function sumReplies(replies: ReplyUsage[]): UsageTotals {
  const live = replies.filter(({ source }) => source === "live");
  const priced = live.flatMap(({ apiEquivalent }) => (apiEquivalent && "price" in apiEquivalent ? [apiEquivalent] : []));
  const completeRuns = priced.filter(({ status }) => status === "complete").length;
  const quotes = live.flatMap(({ providerQuote }) => (providerQuote && providerQuote.replyUsd !== null ? [providerQuote.replyUsd] : []));
  return {
    runs: live.length,
    runsWithTokens: live.filter(({ totalTokens }) => totalTokens !== null).length,
    totalTokens: live.reduce((sum, { totalTokens }) => sum + (totalTokens ?? 0), 0),
    apiEquivalent: { ...priced.map(({ price }) => price).reduce(add, { lowUsd: 0, highUsd: 0 }), completeRuns, partialRuns: priced.length - completeRuns, unknownRuns: live.length - priced.length },
    providerQuote: { usd: quotes.reduce((sum, usd) => sum + usd, 0), runs: quotes.length },
  };
}
