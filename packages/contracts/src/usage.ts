import type { ModelUsage } from "./agents.ts";

/** Where a run's numbers come from. A replay repeats the numbers of an earlier run, and a sample makes them up. */
export type UsageSource = "live" | "replay" | "sample";

/**
 * `missing`: no token count at all. `partial`: some counts are absent, or some tokens have no category.
 * `zero`: everything was reported, and nothing was used.
 */
export type UsageReport = "missing" | "partial" | "zero" | "complete";

export type TokenCategory = "input" | "cacheRead" | "cacheWrite" | "output";

/** Why a part of a run has no price. `tokens` is `null` when even their number is unknown. */
export type PriceGap =
  | { reason: "model-not-listed"; tokens: number | null }
  /** The total is higher than its named categories. */
  | { reason: "unclassified"; tokens: number }
  | { reason: "count-missing"; category: TokenCategory; tokens: null }
  | { reason: "rate-missing"; category: TokenCategory; tokens: number }
  /** The categories add up to more than the total, so they may overlap. */
  | { reason: "counts-contradict"; tokens: number };

/**
 * What the same tokens would cost at the public standard rates of the API. Never a bill, and never added to a provider's quote.
 * Low and high differ when the report does not say which of two rates applies: how long a cache entry lives, or how large each request was.
 * With gaps they only cover the part that has a price.
 */
export interface PriceRange {
  lowUsd: number;
  highUsd: number;
}

export interface ModelPrice {
  /** `null` when nothing of it could be priced. */
  price: PriceRange | null;
  gaps: PriceGap[];
  /** When Octave read these rates. The provider may have changed them earlier. `null` without rates. */
  ratesObservedAt: string | null;
  /** The model had no known rates when the run took place, so these are later ones. */
  isRetrospective: boolean;
}

/** Everything that the details of one reply can show about its usage. */
export interface ReplyUsage {
  runId: string;
  /** `null` for runs from before this was stored. They are never priced. */
  source: UsageSource | null;
  report: UsageReport;
  /**
   * Tokens that were used but never reported, and nobody says how many. Such a reply is never `complete`. The provider's quote includes them.
   * `other-models`: Claude Code leaves out subagents and helper calls when a message continues a discussion.
   * `earlier-answers`: the turn had several answers, and only the last one was reported.
   */
  leftOut: ("other-models" | "earlier-answers")[];
  totalTokens: number | null;
  /** `apiEquivalent` is `null` unless the run is live. */
  models: { usage: ModelUsage; unclassifiedTokens: number | null; apiEquivalent: ModelPrice | null }[];
  /** All models together. `null` when this run is not priced at all, `unknown` when it should be but cannot. */
  apiEquivalent: { status: "complete" | "partial"; price: PriceRange } | { status: "unknown" } | null;
  /** The backend's own price. It counts the whole session, so the share of this reply is unknown when the turn before has no quote. */
  providerQuote: { sessionUsd: number; replyUsd: number | null } | null;
}

/** Finished live runs, each counted once. The counts say how much the sums leave out. */
export interface UsageTotals {
  runs: number;
  runsWithTokens: number;
  totalTokens: number;
  apiEquivalent: PriceRange & { completeRuns: number; partialRuns: number; unknownRuns: number };
  providerQuote: { usd: number; runs: number };
}

export interface UsagePoint {
  discussionId: string;
  backendId: string;
  startedMs: number | null;
  report: UsageReport;
  totalTokens: number | null;
  apiEquivalent: ReplyUsage["apiEquivalent"];
  input: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  output: number | null;
}

/** A project includes the discussions that are linked to it. */
export type UsageScope = { discussionId: string } | { projectId: string } | "everything";
