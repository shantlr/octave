import { expect } from "@playwright/test";

/** What of `actual` differs from `expected`. Numbers may be off by `slack` pixels, which nobody sees and which rounding alone can cause. */
export function differences(actual: unknown, expected: unknown, slack = 1, at = "it"): string[] {
  if (typeof actual === "number" && typeof expected === "number") return Math.abs(actual - expected) <= slack ? [] : [`${at} is ${actual} instead of ${expected}`];
  if (actual && expected && typeof actual === "object" && typeof expected === "object") {
    const [now, then] = [actual, expected] as Record<string, unknown>[];
    return [...new Set([...Object.keys(now!), ...Object.keys(then!)])].flatMap((key) => differences(now![key], then![key], slack, `${at}.${key}`));
  }
  return Object.is(actual, expected) ? [] : [`${at} is ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`];
}

/** For places and sizes that should look the same. */
export const expectNear = (actual: unknown, expected: unknown, slack = 1) => expect(differences(actual, expected, slack)).toEqual([]);
