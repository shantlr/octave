import bundledFile from "./bundled.json" with { type: "json" };
import { parseLiteLlm, readSnapshot, type RateSnapshot } from "./rates.ts";

export const priceFileUrl = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const largestFile = 40 * 1024 * 1024;

/** Reads the public file. The request is the same for everybody: it has no query, cookie, name or usage. */
export async function downloadPrices(request: typeof fetch = fetch): Promise<string> {
  const response = await request(priceFileUrl, { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`The price file answered with ${response.status}`);
  const text = await response.text();
  if (text.length > largestFile) throw new Error("The price file is too large");
  return text;
}

/** Part of the build, so prices work without a network. `tools/update-rates.ts` renews it. */
export const bundledRates: RateSnapshot = readSnapshot(bundledFile)!;

export function updateRates(text: string, previous: RateSnapshot, now = new Date()): RateSnapshot {
  return parseLiteLlm(text, { observedAt: now.toISOString(), source: priceFileUrl, notice: previous.notice }, previous);
}
