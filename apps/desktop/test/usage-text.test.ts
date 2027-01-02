import type { ModelPrice, ModelUsage, PriceGap } from "@octave/contracts";
import { expect, test } from "vitest";
import { describeModel, describeTotal, formatCount, formatPrice, formatUsd } from "../src/renderer/usage-text.ts";

test.each([
  [0, "$0"],
  [0.00000004, "<$0.0001"],
  [0.0001, "$0.0001"],
  [0.00123, "$0.0012"],
  [0.0377, "$0.038"],
  [0.1, "$0.10"],
  [0.999, "$1.00"],
  [12.345, "$12.35"],
  [1234.5, "$1,234.50"],
])("%s dollars read as %s", (usd, text) => {
  expect(formatUsd(usd)).toBe(text);
});

test("a range that looks the same on both ends is one price, and unknown is not zero", () => {
  expect(formatPrice({ lowUsd: 0.12, highUsd: 0.15 })).toBe("$0.12 – $0.15");
  expect(formatPrice({ lowUsd: 438.6287077, highUsd: 665.5332595 })).toBe("$438.63 – $665.53");
  expect(formatPrice({ lowUsd: 1581.615367, highUsd: 2418.5013412 })).toBe("$1,581.62 – $2,418.50");
  expect(formatPrice({ lowUsd: 0.1201, highUsd: 0.1202 })).toBe("$0.12");
  expect(formatCount(null)).toBe("Unknown");
  expect(formatCount(0)).toBe("0");
});

const usage: ModelUsage = { modelId: "m", inputTokens: 1, cachedTokens: 0, cacheWriteTokens: null, outputTokens: 1, reasoningTokens: null, totalTokens: 10 };
const price = (gaps: PriceGap[], change: Partial<ModelPrice> = {}): ModelPrice => ({ price: null, gaps, ratesObservedAt: null, isRetrospective: false, ...change });

test("every gap is explained once", () => {
  const notes = (gap: PriceGap, unclassifiedTokens: number | null = null) => describeModel({ usage, unclassifiedTokens, apiEquivalent: price([gap]) });
  expect(notes({ reason: "unclassified", tokens: 8 }, 8)).toEqual(["8 tokens without a category, so without a price."]);
  expect(notes({ reason: "counts-contradict", tokens: 10 }, -2)).toEqual(["The counts add up to more than the total, so they have no price."]);
  expect(notes({ reason: "model-not-listed", tokens: 10 }, 8)).toEqual(["8 tokens without a category.", "No public price is known for this model."]);
  expect(notes({ reason: "count-missing", category: "cacheWrite", tokens: null })).toEqual(["The number of cache write tokens was not reported."]);
  expect(notes({ reason: "rate-missing", category: "cacheRead", tokens: 1200 })).toEqual(["No public rate for 1,200 cache read tokens."]);
});

test("later prices say so, and a reply without prices still names what has no category", () => {
  expect(describeModel({ usage, unclassifiedTokens: 0, apiEquivalent: price([], { price: { lowUsd: 1, highUsd: 1 }, isRetrospective: true, ratesObservedAt: "2026-12-26T12:00:00Z" }) })).toEqual(["Priced afterwards: no price was known at the time, so this uses rates from 26 Dec 2026."]);
  expect(describeModel({ usage: { ...usage, reasoningTokens: 1 }, unclassifiedTokens: 8, apiEquivalent: null })).toEqual(["Output includes 1 token of reasoning.", "8 tokens without a category."]);
});

test("later rates that priced nothing are not called a price", () => {
  expect(describeModel({ usage, unclassifiedTokens: 8, apiEquivalent: price([{ reason: "unclassified", tokens: 8 }], { isRetrospective: true, ratesObservedAt: "2026-12-26T12:00:00Z" }) })).toEqual(["8 tokens without a category, so without a price."]);
});

test("the total counts a model that only reported its categories", () => {
  const total = (...models: Partial<ModelUsage>[]) => describeTotal({ totalTokens: 1000, models: models.map((change) => ({ usage: { ...usage, ...change }, unclassifiedTokens: null, apiEquivalent: null })) });
  const whole = { totalTokens: 1000 };
  expect(total(whole)).toBe("1,000 tokens");
  expect(total(whole, { totalTokens: null, inputTokens: 5000, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 500 })).toBe("6,500 tokens");
  expect(total(whole, { totalTokens: null, inputTokens: 5000, outputTokens: null })).toBe("At least 6,000 tokens");
  expect(describeTotal({ totalTokens: null, models: [] })).toBe("Total not reported");
});
