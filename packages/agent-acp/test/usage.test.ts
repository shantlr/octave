import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IdleStateUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { Core } from "@octave/core";
import { fixtureIds, scenarios } from "@octave/core/scenarios";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AcpConnector, type AcpConnectorOptions } from "../src/connector.ts";
import { replayConnector } from "../src/demo.ts";
import { sanitize, type Frame } from "../src/recording.ts";
import { readUsage } from "../src/usage.ts";
import { fakeAdapter, recording } from "./support.ts";

const recordings = join(import.meta.dirname, "..", "recordings");
const { submission: _, ...scenario } = scenarios["busy-workspace"];
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-acp-usage-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** `_meta` as the pinned adapters build it: quotaTokenCount in Claude's session-usage.js, toTokenCount in Codex's index.js. */
const quota = (model_usage: unknown) => ({ _meta: { quota: { model_usage } } });
const claude = (model: string, inputTokens: number, cachedInputTokens: number, cachedWriteTokens: number, outputTokens: number) => ({
  model,
  token_count: { totalTokens: inputTokens + cachedInputTokens + cachedWriteTokens + outputTokens, inputTokens, cachedInputTokens, cachedWriteTokens, outputTokens, reasoningOutputTokens: 0 },
});
const codex = (model: string, inputTokens: number, cachedInputTokens: number, cacheWriteInputTokens: number, outputTokens: number, reasoningOutputTokens: number) => ({
  model,
  token_count: { totalTokens: inputTokens + cachedInputTokens + cacheWriteInputTokens + outputTokens, inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningOutputTokens },
});
const read = (model_usage: unknown, costUsd: number | null = null) => readUsage({ sessionUpdate: "state_update", state: "idle", ...quota(model_usage) } as never, costUsd);

/** The end of the turn in a recording. */
function endOf(name: string) {
  const ends = recording(name).frames.flatMap(({ message }) => {
    const { update } = ((message as { params?: unknown }).params ?? {}) as { update?: IdleStateUpdate & { state?: string } };
    return update?.state === "idle" ? [update] : [];
  });
  return ends.at(-1);
}

test("every recording keeps the totals it had, and now also its model", () => {
  const found = Object.fromEntries(
    readdirSync(recordings).map((file) => file.replace(".jsonl", "")).flatMap((name) => {
      const end = endOf(name);
      if (!end) return [];
      const { totalTokens, inputTokens, cachedTokens, outputTokens, models } = readUsage(end, null);
      return [[name, [totalTokens, inputTokens, cachedTokens, outputTokens, models?.map(({ modelId, cacheWriteTokens }) => `${modelId}, cache writes ${cacheWriteTokens}`) ?? null]]];
    }),
  );
  const haiku = ["claude-haiku-5-5, cache writes null"];
  const luna = ["gpt-6-luna, cache writes null"];
  expect(found).toEqual({
    "claude-code-allow": [15833, 278, 11763, 211, haiku],
    // Recorded after cache writes were kept.
    "claude-code-brief": [2832, 2, 0, 1341, ["claude-haiku-5-5, cache writes 1489"]],
    "claude-code-cancel": [7858, 2, 4159, 261, haiku],
    "claude-code-deny": [15574, 4, 11761, 220, haiku],
    "claude-code-read": [15459, 4, 11739, 132, haiku],
    "claude-code-resume": [7585, 2, 4159, 4, haiku],
    "claude-code-resume-2": [7631, 2, 7578, 4, haiku],
    "codex-allow": [24993, 3039, 21870, 84, luna],
    "codex-blocked": [24704, 2774, 21862, 68, luna],
    "codex-cancel": [null, null, null, null, null],
    "codex-deny": [12338, 2675, 9600, 63, luna],
    "codex-read": [24646, 2736, 21856, 54, luna],
    "codex-resume": [12264, 2659, 9600, 5, luna],
    "codex-resume-2": [12310, 48, 12256, 6, luna],
  });
});

test("both adapters report cache writes, each under its own name", () => {
  expect(read([claude("claude-haiku-5-5", 1, 2, 3, 4)]).models).toEqual([{ modelId: "claude-haiku-5-5", inputTokens: 1, cachedTokens: 2, cacheWriteTokens: 3, outputTokens: 4, reasoningTokens: null, totalTokens: 10 }]);
  expect(read([codex("gpt-6-luna", 1, 2, 3, 40, 30)]).models).toEqual([{ modelId: "gpt-6-luna", inputTokens: 1, cachedTokens: 2, cacheWriteTokens: 3, outputTokens: 40, reasoningTokens: 30, totalTokens: 46 }]);
});

test("models stay apart, and a sum leaves out what was not reported", () => {
  const usage = read([claude("claude-opus-5-6", 10, 20, 30, 40), { model: "claude-haiku-5-5", token_count: { totalTokens: 5, inputTokens: 5 } }]);
  expect(usage).toMatchObject({ totalTokens: 105, inputTokens: 15, cachedTokens: 20, outputTokens: 40 });
  expect(usage.models!.map(({ modelId, outputTokens }) => [modelId, outputTokens])).toEqual([["claude-opus-5-6", 40], ["claude-haiku-5-5", null]]);
});

test("no report, an empty one and nonsense are missing, and zero is zero", () => {
  for (const reported of [undefined, null, [], "text", [null], [{ model: "x" }], [{ model: "x", token_count: null }], [{ model: "x", token_count: { totalTokens: "5", inputTokens: -1, outputTokens: 1.5, cachedInputTokens: Number.NaN } }]]) {
    expect(read(reported), JSON.stringify(reported)).toEqual({ totalTokens: null, inputTokens: null, cachedTokens: null, outputTokens: null, costUsd: null, models: null, leftOut: null });
  }
  expect(read([claude("claude-haiku-5-5", 0, 0, 0, 0)])).toMatchObject({ totalTokens: 0, models: [{ inputTokens: 0, cacheWriteTokens: 0 }] });
  expect(read([{ token_count: { totalTokens: 5 } }]).models).toMatchObject([{ modelId: null, totalTokens: 5 }]);
});

test("a turn with several answers says that the earlier ones are missing", () => {
  const end = { sessionUpdate: "state_update", state: "idle", ...quota([claude("claude-haiku-5-5", 1, 2, 3, 4)]) } as never;
  expect([readUsage(end, null).leftOut, readUsage(end, null, 1).leftOut, readUsage(end, null, 2).leftOut]).toEqual([null, null, "earlier-answers"]);
});

test("a new recording keeps the counts of cache writes", () => {
  const frame = { at: 0, from: "agent", message: { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "state_update", state: "idle", ...quota([claude("a", 1, 2, 3, 4), codex("b", 1, 2, 3, 4, 1)]) } } } } as unknown as Frame;
  const text = JSON.stringify(sanitize([frame], "/work/x"));
  expect(text).toContain('"cachedWriteTokens":3');
  expect(text).toContain('"cacheWriteInputTokens":3');
});

function openCore(connector: AcpConnector) {
  connector.restoreCatalog({ backends: connector.catalog.backends.map((backend) => ({ ...backend, availability: { status: "available" }, models: [] })) });
  const core = Core.start({ databasePath: join(folder, "octave.db"), scenario, agent: connector, record: () => {}, onEvent: () => {} });
  const send = async (submissionId: string, backendId: string, end = "completed") => {
    const result = core.handle({ type: "message.submit", discussionId: fixtureIds.diagnostics, submissionId, text: "Hello", selection: { backendId, modelId: null, thinkingId: null } });
    if (result.status !== "accepted") throw new Error(result.reason);
    await vi.waitFor(() => expect(core.handle({ type: "workspace.get" }).runs.find(({ id }) => id === result.runId)?.status).toBe(end), 5000);
    return result.runId;
  };
  return { core, send };
}
const connector = (start: AcpConnectorOptions["start"], source?: "live") => new AcpConnector({ folder: join(folder, "agents"), batchTime: 1, start, ...(source && { source }) });

test("a live turn with two models is priced for each, and reads the same after a restart", async () => {
  const start = () =>
    fakeAdapter({
      identity: "account",
      onPrompt: async (turn) => {
        await turn.update({ sessionUpdate: "usage_update", used: 10, size: 1000, cost: { amount: 0.02, currency: "USD" } });
        await turn.end("end_turn", quota([claude("claude-opus-5-6", 100, 1000, 500, 200), claude("claude-haiku-5-5", 1000, 0, 0, 100)]));
        return "open";
      },
    }).adapter;
  const { core, send } = openCore(connector(start, "live"));
  const runId = await send("s", "claude-code");
  const usage = core.usageOf(runId)!;
  expect(usage).toMatchObject({ source: "live", report: "complete", totalTokens: 2900, providerQuote: { sessionUsd: 0.02, replyUsd: 0.02 }, apiEquivalent: { status: "complete" } });
  // Opus: 100 at $4, 1000 at $0.20, 500 at $5 or $8, 200 at $20 a million. Haiku: 1000 at $0.10 and 100 at $0.50.
  expect(usage.models.map(({ apiEquivalent }) => apiEquivalent!.price)).toEqual([
    { lowUsd: expect.closeTo(0.0071, 12), highUsd: expect.closeTo(0.0086, 12) },
    { lowUsd: expect.closeTo(0.00015, 12), highUsd: expect.closeTo(0.00015, 12) },
  ]);
  core.close();
  const again = openCore(connector(start, "live"));
  expect(again.core.usageOf(runId)).toEqual(usage);
  again.core.close();
});

test("a live agent that is lost before its report leaves the usage missing", async () => {
  const { core, send } = openCore(connector(() => {
    const fake = fakeAdapter({ identity: "account", onPrompt: async (turn) => (await turn.say("Half"), fake.crash(), "open") });
    return fake.adapter;
  }, "live"));
  const runId = await send("s", "codex", "interrupted");
  expect(core.usageOf(runId)).toEqual({ runId, source: "live", report: "missing", leftOut: [], totalTokens: null, models: [], apiEquivalent: { status: "unknown" }, providerQuote: null });
  expect(core.usageTotals("everything")).toMatchObject({ runs: 1, runsWithTokens: 0, totalTokens: 0, apiEquivalent: { unknownRuns: 1 } });
  core.close();
});

test("recorded replies of both agents show their tokens and never cost anything", async () => {
  const { core, send } = openCore(replayConnector(recordings, { folder: join(folder, "agents"), batchTime: 1 }, 0));
  const ids = [await send("one", "claude-code"), await send("two", "codex")];
  expect(ids.map((id) => core.usageOf(id))).toMatchObject([
    // The recording was made before cache writes were kept, so they stay unclassified.
    { source: "replay", report: "partial", totalTokens: 15459, models: [{ unclassifiedTokens: 3584 }], apiEquivalent: null, providerQuote: null },
    { source: "replay", report: "complete", totalTokens: 24646, models: [{ unclassifiedTokens: 0 }], apiEquivalent: null, providerQuote: null },
  ]);
  expect(core.usageTotals("everything")).toMatchObject({ runs: 0, totalTokens: 0 });
  core.close();
});

test("the numbers of real turns match known prices", async () => {
  // The same reports as in the recordings, given by a fake as if they were live.
  const priceOf = async (name: string, backendId: string) => {
    const { core, send } = openCore(connector(() => fakeAdapter({ identity: "account", onPrompt: async (turn) => (await turn.end("end_turn", { _meta: endOf(name)!._meta }), "open") }).adapter, "live"));
    const { models } = core.usageOf(await send(name, backendId))!;
    core.close();
    return models[0]!.apiEquivalent!;
  };
  expect(await priceOf("codex-allow", "codex")).toMatchObject({ price: { lowUsd: expect.closeTo(0.0005646, 12), highUsd: expect.closeTo(0.0005646, 12) }, gaps: [] });
  // Claude Code itself said $0.00096713. The difference is exactly the unclassified part at the price of a cache write for an hour.
  const allow = await priceOf("claude-code-allow", "claude-code");
  expect(allow.gaps).toEqual([{ reason: "unclassified", tokens: 3581 }]);
  expect(allow.price!.lowUsd + 3581 * 2e-7).toBeCloseTo(0.00096713, 12);
});
