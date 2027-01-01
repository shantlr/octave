import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ModelUsage, RunUsage, UsageSource } from "@octave/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedAgent, type AgentConnector, type AgentMessage } from "../src/agent.ts";
import { Core } from "../src/core.ts";
import { migrations } from "../src/migrations.ts";
import { bundledRates } from "../src/pricing/litellm.ts";
import { fixtureIds, scenarios } from "../src/scenarios.ts";
import { Store } from "../src/store.ts";
import { databasePath } from "./support/database.ts";

const { submission: _, ...scenario } = scenarios["busy-workspace"];
const day = 86_400_000;
const start = Date.parse(bundledRates.observedAt) + 1000;
let folder: string;
let path: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-usage-"));
  path = join(folder, "octave.db");
  vi.useFakeTimers({ now: start, toFake: ["Date"] });
  // Nothing here may reach the network, also not by mistake.
  vi.stubGlobal("fetch", () => {
    throw new Error("A test tried to use the network");
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  rmSync(folder, { recursive: true });
});

const haiku = (inputTokens: number, change: Partial<ModelUsage> = {}): ModelUsage => ({ modelId: "claude-haiku-5-5", inputTokens, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: null, totalTokens: inputTokens, ...change });
const usage = (models: ModelUsage[] | null, costUsd: number | null = null): RunUsage => ({ inputTokens: null, cachedTokens: null, outputTokens: null, totalTokens: models?.reduce((sum, { totalTokens }) => sum + (totalTokens ?? 0), 0) ?? null, costUsd, models, leftOut: null });
/** LiteLLM's file with every price multiplied. */
const pricesTimes = (factor: number) => JSON.stringify(Object.fromEntries(Object.entries(bundledRates.models).map(([id, { provider, prices }]) => [id, { litellm_provider: provider, mode: "chat", ...Object.fromEntries(Object.entries(prices).map(([name, price]) => [name, price * factor])) }])));

function open({ source = "live", downloadPrices }: { source?: UsageSource; downloadPrices?: () => Promise<string> } = {}) {
  const names: string[] = [];
  let send: (message: AgentMessage) => void;
  const backend = { id: "claude-code", name: "Claude Code", kind: "live" as const, availability: { status: "available" as const }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } };
  const agent: AgentConnector = {
    catalog: { backends: [backend] },
    onCatalogChange() {},
    restoreCatalog() {},
    refreshCatalog() {},
    connect: (_, onMessage) => ((send = onMessage), { source, answer() {}, cancel() {}, close() {} }),
  };
  const core = Core.start({ databasePath: databasePath(folder), scenario, agent, record: (name) => names.push(name), onEvent: () => {}, ...(downloadPrices && { downloadPrices }) });
  const submit = (submissionId: string, discussionId: string = fixtureIds.checkout) => {
    const result = core.handle({ type: "message.submit", discussionId, submissionId, text: "Hello", selection: { backendId: "claude-code", modelId: null, thinkingId: null } });
    if (result.status !== "accepted") throw new Error(result.reason);
    return result.runId;
  };
  /** Starts a discussion of its own, unless the test wants to continue one. */
  const run = (submissionId: string, reported: RunUsage | null, { discussionId = `d-${submissionId}`, end = "completed" }: { discussionId?: string; end?: "completed" | "cancelled" | "disconnected" } = {}) => {
    core.handle({ type: "discussion.create", discussionId, projectId: fixtureIds.octave });
    const runId = submit(submissionId, discussionId);
    let sequence = 0;
    send({ type: "session", sequence: ++sequence, providerSessionId: `session-of-${discussionId}`, effective: null });
    if (reported) send({ type: "usage", sequence: ++sequence, usage: reported });
    send(end === "disconnected" ? { type: end } : { type: end, sequence: ++sequence });
    return runId;
  };
  return { core, submit, run, names, send: (message: AgentMessage) => send(message), usageOf: (runId: string) => core.usageOf(runId)! };
}

test("missing, partial, zero and complete stay different, also after a restart", () => {
  const { core, run } = open();
  const reports = {
    missing: run("missing", null, { end: "disconnected" }),
    "only a quote": run("quote", usage(null, 0.5)),
    "only totals": run("totals", { ...usage(null), totalTokens: 50 }),
    "a category missing": run("category", usage([haiku(10, { cacheWriteTokens: null, totalTokens: 30 })])),
    "a model without counts": run("model", usage([haiku(10), haiku(0, { inputTokens: null, totalTokens: null })])),
    zero: run("zero", usage([haiku(0)])),
    complete: run("complete", usage([haiku(10)]), { end: "cancelled" }),
  };
  const read = (from: Core) => Object.fromEntries(Object.entries(reports).map(([name, id]) => [name, `${from.usageOf(id)!.report}, price ${from.usageOf(id)!.apiEquivalent!.status}`]));
  const expected = {
    missing: "missing, price unknown",
    "only a quote": "missing, price unknown",
    "only totals": "partial, price unknown",
    "a category missing": "partial, price partial",
    "a model without counts": "partial, price partial",
    zero: "zero, price complete",
    complete: "complete, price complete",
  };
  expect(read(core)).toEqual(expected);
  const before = Object.values(reports).map((id) => core.usageOf(id));
  core.close();
  const again = open();
  expect(read(again.core)).toEqual(expected);
  expect(Object.values(reports).map((id) => again.core.usageOf(id))).toEqual(before);
  again.core.close();
});

test("a run that a crash cut off keeps its report, and is not counted before it has ended", () => {
  const first = open();
  const runId = first.submit("s");
  first.send({ type: "usage", sequence: 1, usage: usage([haiku(1000)]) });
  expect(first.core.usageTotals("everything").runs).toBe(0);
  first.core.close();
  const { core, usageOf } = open();
  expect(core.handle({ type: "workspace.get" }).runs.find(({ id }) => id === runId)).toMatchObject({ status: "interrupted", usage: { totalTokens: 1000 } });
  expect(usageOf(runId)).toMatchObject({ report: "complete", totalTokens: 1000 });
  expect(core.usageTotals("everything")).toMatchObject({ runs: 1, totalTokens: 1000 });
  core.close();
});

test("a report that arrives twice or grows is one report", () => {
  const { core, submit, send, usageOf } = open();
  const runId = submit("s");
  send({ type: "usage", sequence: 1, usage: usage([haiku(1000)]) });
  send({ type: "usage", sequence: 1, usage: usage([haiku(1000)]) });
  send({ type: "usage", sequence: 2, usage: usage([haiku(3000)]) });
  send({ type: "completed", sequence: 3 });
  send({ type: "usage", sequence: 4, usage: usage([haiku(9000)]) });
  expect(usageOf(runId).totalTokens).toBe(3000);
  expect(core.usageTotals("everything")).toMatchObject({ runs: 1, totalTokens: 3000 });
  core.close();
});

test("a new price only counts for later runs", async () => {
  const downloadPrices = vi.fn(async () => pricesTimes(3));
  const first = open({ downloadPrices });
  const old = first.run("old", usage([haiku(10_000)]));
  const oldPrice = first.usageOf(old).apiEquivalent;
  expect(oldPrice).toMatchObject({ status: "complete", price: { lowUsd: expect.closeTo(0.001, 12) } });
  expect(downloadPrices).not.toHaveBeenCalled();

  vi.setSystemTime(start + day);
  first.run("trigger", null);
  await vi.waitFor(() => expect(first.names).toContain("rates.refreshed"));
  const later = first.run("later", usage([haiku(10_000)]));
  expect(downloadPrices).toHaveBeenCalledTimes(1);
  first.core.close();

  // Offline from here on.
  const { core, usageOf } = open();
  expect(usageOf(old).apiEquivalent).toEqual(oldPrice);
  expect(usageOf(old).models[0]!.apiEquivalent).toMatchObject({ ratesObservedAt: bundledRates.observedAt, isRetrospective: false });
  expect(usageOf(later).apiEquivalent).toMatchObject({ price: { lowUsd: expect.closeTo(0.003, 12) } });
  expect(usageOf(later).models[0]!.apiEquivalent).toMatchObject({ ratesObservedAt: expect.stringContaining(new Date(start + day).toISOString().slice(0, 10)), isRetrospective: false });
  core.close();
});

test("a model that gets its first price later says so", async () => {
  const withNew = JSON.stringify({ ...JSON.parse(pricesTimes(1)), "claude-new": { litellm_provider: "anthropic", mode: "chat", input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 } });
  const { core, run, usageOf, names } = open({ downloadPrices: async () => withNew });
  const runId = run("s", usage([haiku(1000, { modelId: "claude-new" })]));
  expect(usageOf(runId)).toMatchObject({ report: "complete", totalTokens: 1000, apiEquivalent: { status: "unknown" } });
  vi.setSystemTime(start + day);
  run("trigger", null);
  await vi.waitFor(() => expect(names).toContain("rates.refreshed"));
  expect(usageOf(runId).models[0]!.apiEquivalent).toMatchObject({ price: { lowUsd: expect.closeTo(0.001, 12) }, isRetrospective: true });
  core.close();
});

test.each([["offline", async () => Promise.reject(new Error("offline"))], ["a broken file", async () => "{}"]])("%s keeps the known prices, and the next try waits an hour", async (_, answer) => {
  const downloadPrices = vi.fn<() => Promise<string>>(answer);
  const { core, run, usageOf, names } = open({ downloadPrices });
  vi.setSystemTime(start + 5 * day);
  const runId = run("one", usage([haiku(1000)]));
  await vi.waitFor(() => expect(names).toContain("rates.refresh-failed"));
  run("two", null);
  expect(downloadPrices).toHaveBeenCalledTimes(1);
  vi.setSystemTime(start + 5 * day + 3_600_001);
  run("three", null);
  expect(downloadPrices).toHaveBeenCalledTimes(2);
  expect(usageOf(runId).apiEquivalent).toMatchObject({ status: "complete" });
  core.close();
});

test("a damaged copy of the prices falls back to the ones in the build", () => {
  open().core.close();
  const database = new DatabaseSync(path);
  database.exec(`INSERT INTO rate_cache (only_row, content) VALUES (1, '{"observedAt":"2030-01-01T00:00:00Z","models":{"claude-haiku-5-5":')`);
  database.close();
  const { core, run, usageOf } = open();
  expect(usageOf(run("s", usage([haiku(1000)]))).models[0]!.apiEquivalent!.ratesObservedAt).toBe(bundledRates.observedAt);
  core.close();
});

test.each(["replay", "sample"] as const)("a %s shows its tokens, but costs nothing and downloads nothing", (source) => {
  const downloadPrices = vi.fn(async () => pricesTimes(1));
  const { core, run, usageOf } = open({ source, downloadPrices });
  vi.setSystemTime(start + 5 * day);
  const runId = run("s", usage([haiku(1000)], 0.7));
  expect(usageOf(runId)).toMatchObject({ source, report: "complete", totalTokens: 1000, apiEquivalent: null, providerQuote: null, models: [{ apiEquivalent: null }] });
  expect(core.usageTotals("everything")).toMatchObject({ runs: 0, totalTokens: 0, apiEquivalent: { highUsd: 0 }, providerQuote: { usd: 0 } });
  expect(downloadPrices).not.toHaveBeenCalled();
  core.close();
});

test("a shared discussion counts in both projects, and once in total", () => {
  const { core, run } = open();
  run("shared", usage([haiku(1000)], 0.1), { discussionId: fixtureIds.checkout });
  run("other", usage([haiku(10)], 0.2), { discussionId: fixtureIds.diagnostics });
  const tokens = (scope: Parameters<Core["usageTotals"]>[0]) => core.usageTotals(scope).totalTokens;
  const history = core.handle({ type: "usage.history" });
  expect(history).toHaveLength(2);
  expect(history.reduce((total, point) => total + (point.totalTokens ?? 0), 0)).toBe(tokens("everything"));
  const prices = history.flatMap(p => p.apiEquivalent && "price" in p.apiEquivalent ? [p.apiEquivalent.price] : []);
  for (const key of ["lowUsd", "highUsd"] as const) {
    expect(prices.reduce((sum, p) => sum + p[key], 0)).toBe(core.usageTotals("everything").apiEquivalent[key]);
  }
  expect(tokens({ projectId: fixtureIds.oes })).toBe(1000);
  expect(tokens({ projectId: fixtureIds.octave })).toBe(1010);
  expect(tokens({ discussionId: fixtureIds.checkout })).toBe(1000);
  expect(core.usageTotals("everything")).toMatchObject({ runs: 2, totalTokens: 1010, providerQuote: { usd: expect.closeTo(0.3, 12), runs: 2 } });
  core.close();
});

test("the backend's quote grows with its session, so each reply only gets its own share", () => {
  const { core, run, usageOf } = open();
  const next = (id: string, reported: RunUsage | null) => run(id, reported, { discussionId: fixtureIds.checkout });
  const ids = [next("1", usage([haiku(10)], 0.1)), next("2", usage([haiku(10)], 0.25)), next("3", null), next("4", usage([haiku(10)], 0.4)), next("5", usage([haiku(10)], 0.05))];
  expect(ids.map((id) => usageOf(id).providerQuote)).toEqual([
    { sessionUsd: 0.1, replyUsd: 0.1 },
    { sessionUsd: 0.25, replyUsd: 0.15 },
    null,
    { sessionUsd: 0.4, replyUsd: null },
    { sessionUsd: 0.05, replyUsd: null },
  ]);
  expect(core.usageTotals("everything").providerQuote).toEqual({ usd: 0.25, runs: 2 });
  core.close();
});

test("runs from before the breakdown keep their totals, and get no price", () => {
  new Store(path, migrations.slice(0, 4)).close();
  const database = new DatabaseSync(path);
  const agent = (backendId: string) => JSON.stringify({ backendId, modelId: null, thinkingId: null });
  database.exec(`INSERT INTO projects (id, name, color, position) VALUES ('p', 'Project', '#000', 0);
    INSERT INTO discussions (id, title, home_project_id, position) VALUES ('d', 'Discussion', 'p', 0);
    INSERT INTO runs (id, discussion_id, submission_id, connection_id, status, origin, agent, usage) VALUES
      ('old', 'd', 's1', 'c1', 'completed', 'user', '${agent("claude-code")}', '{"totalTokens":15459,"inputTokens":4,"cachedTokens":11739,"outputTokens":132,"costUsd":0.0009}'),
      ('silent', 'd', 's2', 'c2', 'cancelled', 'user', '${agent("codex")}', NULL),
      ('scripted', 'd', 's3', 'c3', 'completed', 'user', '${agent("sample")}', NULL)`);
  database.close();
  const { core, usageOf } = open();
  expect(core.handle({ type: "workspace.get" }).runs.map(({ usage }) => usage)).toEqual([{ totalTokens: 15459, inputTokens: 4, cachedTokens: 11739, outputTokens: 132, costUsd: 0.0009, models: null, leftOut: null }, null, null]);
  expect(usageOf("old")).toEqual({ runId: "old", source: null, report: "partial", leftOut: [], totalTokens: 15459, models: [], apiEquivalent: null, providerQuote: null });
  expect(usageOf("silent")).toMatchObject({ source: null, report: "missing" });
  expect(usageOf("scripted").source).toBe("sample");
  expect(core.usageTotals("everything").runs).toBe(0);
  core.close();
});

test("a quote that drops and comes back does not charge the earlier turns again", () => {
  const { core, run, usageOf } = open();
  const ids = [0.5, 0, 0.6, 0.7].map((quote, index) => run(String(index), usage([haiku(10)], quote), { discussionId: fixtureIds.checkout }));
  expect(ids.map((id) => usageOf(id).providerQuote!.replyUsd)).toEqual([0.5, null, null, expect.closeTo(0.1, 12)]);
  expect(core.usageTotals("everything").providerQuote).toEqual({ usd: expect.closeTo(0.6, 12), runs: 2 });
  core.close();
});

test("a continued Claude Code reply only reports its main model, so it is never complete", () => {
  const { core, run, usageOf } = open();
  const ids = ["first", "second"].map((id) => run(id, usage([haiku(1000)]), { discussionId: fixtureIds.checkout }));
  expect(ids.map((id) => usageOf(id))).toMatchObject([
    { report: "complete", leftOut: [], apiEquivalent: { status: "complete" } },
    { report: "partial", leftOut: ["other-models"], apiEquivalent: { status: "partial", price: { lowUsd: expect.closeTo(0.0001, 12) } } },
  ]);
  expect(core.usageTotals("everything").apiEquivalent).toMatchObject({ completeRuns: 1, partialRuns: 1 });
  core.close();
});

test("tokens without a price are unknown, not free, when another model used nothing", () => {
  const { core, run, usageOf } = open();
  const runId = run("s", usage([haiku(0), haiku(50_000, { modelId: "claude-unlisted" })]));
  expect(usageOf(runId).apiEquivalent).toEqual({ status: "unknown" });
  expect(core.usageTotals("everything").apiEquivalent).toMatchObject({ partialRuns: 0, unknownRuns: 1 });
  core.close();
});

test("a turn that lost its earlier answers stays partial after a restart, and its quote stays whole", () => {
  const { core, run } = open();
  const runId = run("s", { ...usage([haiku(1000)], 0.3), leftOut: "earlier-answers" });
  const silent = run("silent", { ...usage([haiku(0)]), leftOut: "earlier-answers" });
  core.close();
  const again = open();
  expect(again.usageOf(runId)).toMatchObject({ report: "partial", leftOut: ["earlier-answers"], totalTokens: 1000, apiEquivalent: { status: "partial" }, providerQuote: { replyUsd: 0.3 } });
  expect(again.usageOf(silent)).toMatchObject({ report: "partial", apiEquivalent: { status: "unknown" } });
  expect(again.core.usageTotals("everything").apiEquivalent).toMatchObject({ completeRuns: 0, partialRuns: 1, unknownRuns: 1 });
  again.core.close();
});

test("a window gets the same details through a command, and an unknown run is refused", () => {
  const { core, run, usageOf } = open();
  const runId = run("s", usage([haiku(1000)], 0.3));
  const history = core.handle({ type: "usage.history" });
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({ startedMs: expect.any(Number), totalTokens: core.usageTotals("everything").totalTokens, apiEquivalent: usageOf(runId).apiEquivalent });
  expect(core.handle({ type: "usage.get", runId })).toEqual({ status: "loaded", usage: usageOf(runId) });
  expect(core.handle({ type: "usage.get", runId: "nobody" })).toEqual({ status: "rejected", reason: "unknown-run" });
  core.close();
});

test("the made-up history of a scenario counts as samples", () => {
  const core = Core.start({ databasePath: path, scenario: scenarios["long-history"], agent: new ScriptedAgent({ script: () => [] }), record: () => {}, onEvent: () => {} });
  const { runs } = core.handle({ type: "workspace.get" });
  expect(runs.length).toBeGreaterThan(1);
  expect(new Set(runs.map(({ id }) => core.usageOf(id)!.source))).toEqual(new Set(["sample"]));
  core.close();
});
