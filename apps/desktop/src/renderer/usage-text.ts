import type { ModelPrice, ModelUsage, PriceGap, PriceRange, ReplyUsage, TokenCategory } from "@octave/contracts";

const numbers = new Intl.NumberFormat("en-US");
const dates = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** Unknown is never shown as zero. */
export const formatCount = (count: number | null) => (count === null ? "Unknown" : numbers.format(count));
export const formatTokens = (count: number) => `${numbers.format(count)} ${count === 1 ? "token" : "tokens"}`;
export const formatDate = (time: string) => dates.format(new Date(time));

/** Below this, more digits would only pretend to be exact. */
const smallest = 0.0001;

/** Cents from one dollar on, and two digits that matter below it. */
export function formatUsd(usd: number) {
  if (usd === 0) return "$0";
  if (usd < smallest) return `<$${smallest}`;
  const digits = Math.max(2, 1 - Math.floor(Math.log10(usd)));
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: digits })}`;
}

export function formatPrice({ lowUsd, highUsd }: PriceRange) {
  const [low, high] = [formatUsd(lowUsd), formatUsd(highUsd)];
  return low === high ? low : `${low} – ${high}`;
}

const categories: Record<TokenCategory, string> = { input: "input", cacheRead: "cache read", cacheWrite: "cache write", output: "output" };

function describeGap(gap: PriceGap) {
  switch (gap.reason) {
    case "model-not-listed":
      return "No public price is known for this model.";
    case "unclassified":
      return `${formatTokens(gap.tokens)} without a category, so without a price.`;
    case "count-missing":
      return `The number of ${categories[gap.category]} tokens was not reported.`;
    case "rate-missing":
      return `No public rate for ${numbers.format(gap.tokens)} ${categories[gap.category]} tokens.`;
    case "counts-contradict":
      return "The counts add up to more than the total, so they have no price.";
  }
}

/** The reported total leaves out each model that did not report one of its own, so its categories are added up instead. */
export function describeTotal({ totalTokens, models }: Pick<ReplyUsage, "totalTokens" | "models">) {
  const missing = models.filter(({ usage }) => usage.totalTokens === null).flatMap(({ usage }) => [usage.inputTokens, usage.cachedTokens, usage.cacheWriteTokens, usage.outputTokens]);
  if (totalTokens === null && missing.every((count) => count === null)) return "Total not reported";
  const total = missing.reduce<number>((sum, count) => sum + (count ?? 0), totalTokens ?? 0);
  return missing.includes(null) ? `At least ${formatTokens(total)}` : formatTokens(total);
}

/** What someone has to know to read the numbers of one model. */
export function describeModel({ usage, unclassifiedTokens, apiEquivalent }: { usage: ModelUsage; unclassifiedTokens: number | null; apiEquivalent: ModelPrice | null }) {
  const gaps = apiEquivalent?.gaps ?? [];
  const notes = gaps.map(describeGap);
  // A gap in the price says it already, but not every gap covers it.
  if (unclassifiedTokens && !gaps.some(({ reason }) => reason === "unclassified" || reason === "counts-contradict")) {
    notes.unshift(unclassifiedTokens > 0 ? `${formatTokens(unclassifiedTokens)} without a category.` : "The counts add up to more than the total.");
  }
  if (usage.reasoningTokens) notes.unshift(`Output includes ${formatTokens(usage.reasoningTokens)} of reasoning.`);
  if (apiEquivalent?.price && apiEquivalent.isRetrospective && apiEquivalent.ratesObservedAt) notes.push(`Priced afterwards: no price was known at the time, so this uses rates from ${formatDate(apiEquivalent.ratesObservedAt)}.`);
  return notes;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const billions = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Short enough for a column of a chart. */
export const formatShortTokens = (count: number) => (count >= 999_950_000 ? `${billions.format(count / 1e9)}B` : compact.format(count));

/** Whole dollars once cents no longer matter beside them. */
export const formatShortUsd = (usd: number) => (usd >= 9.995 ? `$${numbers.format(Math.round(usd))}` : formatUsd(usd));
