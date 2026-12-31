import type { ModelUsage } from "@octave/contracts";
import { expect, test, vi } from "vitest";
import { bundledRates, downloadPrices, priceFileUrl, updateRates } from "../src/pricing/litellm.ts";
import { findRates, parseLiteLlm, readSnapshot } from "../src/pricing/rates.ts";
import { priceModel } from "../src/pricing/usage.ts";

const head = { observedAt: "2026-12-25T00:00:00.000Z", source: "test", notice: "MIT" };
const million = 1e-6;
/** The shape of LiteLLM's file, with invented prices. */
const file = {
  sample_spec: { litellm_provider: "one of https://docs.litellm.ai/docs/providers", mode: "one of: chat", input_cost_per_token: 0 },
  "claude-a": {
    litellm_provider: "anthropic", mode: "chat", max_input_tokens: 1_000_000,
    input_cost_per_token: 1 * million, output_cost_per_token: 5 * million, cache_read_input_token_cost: 0.1 * million,
    cache_creation_input_token_cost: 1.25 * million, cache_creation_input_token_cost_above_1hr: 2 * million,
    input_cost_per_token_batches: 0.5 * million, output_cost_per_token_priority: 50 * million,
  },
  "gpt-a": { litellm_provider: "openai", mode: "responses", input_cost_per_token: 1 * million, input_cost_per_token_above_100k_tokens: 2 * million, output_cost_per_token: 10 * million, cache_read_input_token_cost: 0.1 * million },
  "bedrock/claude-a": { litellm_provider: "bedrock", mode: "chat", input_cost_per_token: 9 * million, output_cost_per_token: 9 * million },
  "gpt-image": { litellm_provider: "openai", mode: "image_generation", input_cost_per_token: 1 * million, output_cost_per_token: 1 * million },
  "gpt-free": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 0, output_cost_per_token: 0 },
  "gpt-per-million": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 1.25, output_cost_per_token: 10 },
};
const snapshot = parseLiteLlm(JSON.stringify(file), head);

const model = (change: Partial<ModelUsage>): ModelUsage => ({ modelId: "claude-a", inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: null, totalTokens: null, ...change });
const price = (change: Partial<ModelUsage>, backendId = "claude-code") => priceModel(model(change), backendId, null, snapshot);

test("only standard token prices of the two providers are kept", () => {
  expect(Object.keys(snapshot.models)).toEqual(["claude-a", "gpt-a"]);
  expect(Object.keys(snapshot.models["claude-a"]!.prices).some((name) => /batches|priority|max_input/.test(name))).toBe(false);
});

test("a damaged file never replaces known prices", () => {
  const many = parseLiteLlm(JSON.stringify({ ...file, "gpt-b": file["gpt-a"], "gpt-c": file["gpt-a"] }), head);
  for (const text of ["<html>", "[]", "null", "{}", JSON.stringify({ "claude-a": file["claude-a"] })]) expect(() => parseLiteLlm(text, head, snapshot)).toThrow();
  expect(() => parseLiteLlm(JSON.stringify(file), head, many)).toThrow("lost most of its models");
  expect(readSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  for (const broken of [null, {}, { ...snapshot, observedAt: "soon" }, { ...snapshot, models: { x: { provider: "openai", prices: { input_cost_per_token: "1" } } } }]) expect(readSnapshot(broken)).toBeUndefined();
});

test("a name has to match exactly, and with the provider behind the agent", () => {
  expect(findRates(snapshot, "claude-code", "claude-a")).toBeDefined();
  expect(findRates(snapshot, "claude-code", "claude-a[1m]")).toBeDefined();
  for (const name of ["claude-a-20261225", "claude", "bedrock/claude-a", "gpt-a", "constructor", "__proto__", "", null]) expect(findRates(snapshot, "claude-code", name), String(name)).toBeUndefined();
  expect(findRates(snapshot, "sample", "claude-a")).toBeUndefined();
});

test("each category has its own rate, and an unknown cache duration gives a range", () => {
  const { price: range, gaps } = price({ inputTokens: 1000, cachedTokens: 1000, cacheWriteTokens: 1000, outputTokens: 1000, totalTokens: 4000 });
  expect(range!.lowUsd).toBeCloseTo((1 + 0.1 + 1.25 + 5) / 1000, 12);
  expect(range!.highUsd).toBeCloseTo((1 + 0.1 + 2 + 5) / 1000, 12);
  expect(gaps).toEqual([]);
});

test("reasoning is not charged on top of the output", () => {
  const usage = { modelId: "gpt-a", outputTokens: 100, totalTokens: 100 };
  expect(price({ ...usage, reasoningTokens: 80 }, "codex")).toEqual(price(usage, "codex"));
});

test("a context tier only counts when a single request could have reached it", () => {
  const at = (inputTokens: number, outputTokens = 0) => price({ modelId: "gpt-a", inputTokens, outputTokens, totalTokens: inputTokens + outputTokens }, "codex").price!;
  expect(at(100_000, 50_000).lowUsd).toBe(at(100_000, 50_000).highUsd);
  expect(at(100_001).highUsd).toBeCloseTo(at(100_001).lowUsd * 2, 12);
  // With an unknown size, the higher tier stays possible.
  expect(price({ modelId: "gpt-a", inputTokens: 1000, cachedTokens: null }, "codex").price).toEqual({ lowUsd: 0.001, highUsd: 0.002 });
});

test("what is unknown is named, and never gets a price", () => {
  expect(price({ inputTokens: 10, cacheWriteTokens: null, totalTokens: 50 }).gaps).toEqual([{ reason: "unclassified", tokens: 40 }]);
  expect(price({ inputTokens: 10, cacheWriteTokens: null }).gaps).toEqual([{ reason: "count-missing", category: "cacheWrite", tokens: null }]);
  expect(price({ modelId: "gpt-a", inputTokens: 10, cacheWriteTokens: 5, totalTokens: 15 }, "codex").gaps).toEqual([{ reason: "rate-missing", category: "cacheWrite", tokens: 5 }]);
  expect(price({ modelId: "claude-new", inputTokens: 10, totalTokens: 10 })).toMatchObject({ price: null, gaps: [{ reason: "model-not-listed", tokens: 10 }] });
  expect(price({ inputTokens: 100, cachedTokens: 90, totalTokens: 100 })).toMatchObject({ price: null, gaps: [{ reason: "counts-contradict", tokens: 100 }] });
  expect(price({ inputTokens: null, cachedTokens: null, cacheWriteTokens: null, outputTokens: null, totalTokens: 100 }).price).toBeNull();
  expect(price({ modelId: "claude-new", totalTokens: 0 })).toMatchObject({ price: { lowUsd: 0, highUsd: 0 }, gaps: [] });
});

test.each([["claude-code", "claude-haiku-5-5"], ["codex", "gpt-6-luna"]])("without a network, %s has a price for every kind of token", (backendId, modelId) => {
  const { price, gaps } = priceModel(model({ modelId, inputTokens: 1000, cachedTokens: 1000, cacheWriteTokens: 1000, outputTokens: 1000, totalTokens: 4000 }), backendId, null, bundledRates);
  expect(gaps).toEqual([]);
  // Wide enough for new prices, and too narrow for another unit: 0.01 to 1000 dollars per million tokens.
  expect(price!.lowUsd).toBeGreaterThan(0.00004);
  expect(price!.highUsd).toBeLessThan(4);
});

test("the prices in the build carry the license, and renewed prices keep it", () => {
  expect(bundledRates.notice).toMatch(/MIT License[\s\S]*Copyright \(c\) 2023 Berri AI[\s\S]*Permission is hereby granted/);
  const renewed = updateRates(JSON.stringify(file), { ...snapshot, notice: "Keep me", source: "old" }, new Date("2026-12-27T00:00:00.000Z"));
  expect(renewed).toEqual({ observedAt: "2026-12-27T00:00:00.000Z", source: priceFileUrl, notice: "Keep me", models: snapshot.models });
});

test("the request is the same for everybody", async () => {
  const request = vi.fn<typeof fetch>(async () => new Response("{}"));
  await downloadPrices(request);
  expect(request).toHaveBeenCalledExactlyOnceWith(priceFileUrl, { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: expect.any(AbortSignal) });
  expect(new URL(priceFileUrl).search).toBe("");
  await expect(downloadPrices(async () => new Response("", { status: 503 }))).rejects.toThrow("503");
});

test("a model with one bad price keeps its last good prices and their date", () => {
  const later = { ...head, observedAt: "2026-12-27T00:00:00.000Z" };
  const broken = JSON.stringify({ ...file, "claude-a": { ...file["claude-a"], cache_read_input_token_cost: null }, "claude-b": file["claude-a"] });
  const next = readSnapshot(JSON.parse(JSON.stringify(parseLiteLlm(broken, later, snapshot))))!;
  expect(next.models["claude-a"]).toEqual({ ...snapshot.models["claude-a"], observedAt: head.observedAt });
  const dateOf = (modelId: string, from = next) => priceModel(model({ modelId, inputTokens: 1, totalTokens: 1 }), "claude-code", null, from).ratesObservedAt;
  expect([dateOf("claude-a"), dateOf("claude-b")]).toEqual([head.observedAt, later.observedAt]);
  // Still the first date when the next file is broken too, and the new one once it is repaired.
  const third = { ...head, observedAt: "2026-12-28T00:00:00.000Z" };
  expect(dateOf("claude-a", parseLiteLlm(broken, third, next))).toBe(head.observedAt);
  expect(dateOf("claude-a", parseLiteLlm(JSON.stringify({ ...file, "claude-b": file["claude-a"] }), third, next))).toBe(third.observedAt);
});
