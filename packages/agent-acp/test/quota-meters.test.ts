import type { QuotaMeter, QuotaPool } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { expect, test } from "vitest";
import type { BackendId } from "../src/events.ts";
import { readQuota } from "../src/quota-meters.ts";

// Made-up values, in the shapes that claude-agent-acp 0.119.2 and codex-acp 2.17.0 build.
const receivedAt = Date.parse("2030-01-01T12:00:00Z");
const minute = 60_000;
const soon = "2030-01-01T12:03:00.000Z";
const later = "2030-01-05T00:00:00.000Z";

const fiveHours = (change: Partial<QuotaMeter> = {}): QuotaMeter => ({ meterId: "five_hour", label: "5-hour limit", usedPercent: 41.5, window: "PT5H", resetsAt: soon, ...change });
const week = (change: Partial<QuotaMeter> = {}): QuotaMeter => ({ meterId: "seven_day", label: "Weekly limit", usedPercent: 12, window: "P7D", resetsAt: later, ...change });
const plan = (meters: QuotaMeter[], state: string | null = "available"): QuotaPool => ({ poolId: "plan", label: "Plan usage", state, meters });

const read = (backendId: BackendId, pools: QuotaPool[], ageMs = 0, maxAgeMs?: number) => readQuota({ backendId, pools, receivedAt }, receivedAt + ageMs, maxAgeMs);
const readPlan = (meters: QuotaMeter[], state?: string | null, ageMs?: number) => read("claude-code", [plan(meters, state)], ageMs).account!;

test("Claude Code reports windows of the account, of one model and of paid usage", () => {
  const reading = read("claude-code", [
    plan([fiveHours(), week()]),
    { poolId: "seven_day_opus", label: "Opus weekly", state: "exhausted", meters: [week({ usedPercent: 100, status: "exceeded" })] },
    { poolId: "extra_usage", label: "Extra usage", state: "available", meters: [{ meterId: "monthly_cap", usedPercent: 25, used: 12.5, limit: 50, unit: "USD" }] },
  ]);
  expect(reading.source).toBe("reported");
  expect(reading.account).toMatchObject({
    state: "available",
    meters: [
      { meterId: "five_hour", usedPercent: 41.5, resetsAt: soon, window: "PT5H", freshness: "current" },
      { meterId: "seven_day", usedPercent: 12, resetsAt: later, window: "P7D", freshness: "current" },
    ],
  });
  expect(reading.models).toMatchObject([{ model: "Opus", state: "exhausted", meters: [{ usedPercent: 100, lastStatus: "exceeded" }] }]);
  expect(reading.credits).toMatchObject({ state: "available", meters: [{ usedPercent: 25, lastAmounts: { used: 12.5, limit: 50, remaining: null, unit: "USD" } }] });
  expect(reading.unrecognized).toEqual([]);
});

test("Codex keeps its subscription when the paid credits are used up", () => {
  const reading = read("codex", [
    { poolId: "codex", state: "available", meters: [{ meterId: "primary", usedPercent: 30, window: "PT5H", resetsAt: soon }, { meterId: "secondary", usedPercent: 8, window: "P7D", resetsAt: later }] },
    { poolId: "codex_example", label: "Example-Model", meters: [{ meterId: "primary", usedPercent: 0, window: "PT5H", resetsAt: soon }] },
    { poolId: "credits", label: "Credits", state: "exhausted", meters: [{ meterId: "balance", unit: "credits", remaining: 0, status: "exceeded" }] },
  ]);
  expect(reading.account).toMatchObject({ state: "available", meters: [{ usedPercent: 30 }, { usedPercent: 8 }] });
  expect(reading.models).toMatchObject([{ model: "Example-Model", state: "unknown", meters: [{ usedPercent: 0 }] }]);
  expect(reading.credits).toMatchObject({ state: "exhausted", meters: [{ usedPercent: null, lastAmounts: { remaining: 0, unit: "credits" } }] });
});

test("no data is unknown, before and after the first answer", () => {
  const nothing = { account: null, models: [], credits: null, unrecognized: [] };
  expect(readQuota(undefined, receivedAt)).toEqual({ source: "none", ...nothing });
  expect(read("claude-code", [])).toEqual({ source: "empty", ...nothing });
});

test("credits alone say nothing about the subscription", () => {
  const reading = read("claude-code", [{ poolId: "extra_usage", state: "available", meters: [] }]);
  expect(reading).toMatchObject({ source: "reported", account: null, credits: { state: "available" } });
});

test("a pool that this version does not know is kept apart", () => {
  expect(read("claude-code", [{ poolId: "new_pool", meters: [] }])).toMatchObject({ account: null, models: [], unrecognized: [{ poolId: "new_pool" }] });
  expect(read("codex", [{ poolId: "limit:credits", meters: [] }])).toMatchObject({ models: [], credits: null, unrecognized: [{ poolId: "limit:credits" }] });
});

test.each([
  ["missing", undefined, null, []],
  ["null", null, null, []],
  ["zero", 0, 0, []],
  ["over the limit", 104, 104, []],
  ["negative", -1, null, ["usedPercent"]],
  ["not a number", Number.NaN, null, ["usedPercent"]],
  ["infinite", Number.POSITIVE_INFINITY, null, ["usedPercent"]],
])("a percentage that is %s", (_, sent, usedPercent, invalid) => {
  const { usedPercent: _left, ...rest } = week();
  const meter = sent === undefined ? rest : { ...rest, usedPercent: sent };
  expect(readPlan([meter]).meters[0]).toMatchObject({ usedPercent, lastUsedPercent: usedPercent, invalid });
});

test("a reset time that cannot be read is dropped, and the percentage stays", () => {
  expect(readPlan([week({ resetsAt: "next week" })]).meters[0]).toMatchObject({ resetsAt: null, usedPercent: 12, freshness: "current", invalid: ["resetsAt"] });
  expect(readPlan([week({ resetsAt: null })]).meters[0]).toMatchObject({ resetsAt: null, usedPercent: 12, invalid: [] });
});

test("a reset time keeps its own time zone", () => {
  const resetsAt = "2030-01-01T14:03:00+02:00";
  expect(readPlan([fiveHours({ resetsAt })], "available", 2 * minute).meters[0]).toMatchObject({ resetsAt, freshness: "current" });
  expect(readPlan([fiveHours({ resetsAt })], "available", 3 * minute).meters[0]).toMatchObject({ resetsAt, freshness: "reset-passed" });
});

test("a reset makes only its own window unknown", () => {
  const { state, meters } = readPlan([fiveHours(), week()], "available", 3 * minute);
  expect(state).toBe("available");
  expect(meters).toMatchObject([
    { usedPercent: null, lastUsedPercent: 41.5, resetsAt: soon, freshness: "reset-passed" },
    { usedPercent: 12, freshness: "current" },
  ]);
});

const full = { usedPercent: 100, status: "exceeded" };
test.each([
  ["before the reset", [fiveHours(full), week()], 2, "exhausted"],
  ["after the reset, until a refresh", [fiveHours(full), week()], 3, "unknown"],
  ["while another window is still full", [fiveHours(full), week(full)], 3, "exhausted"],
  ["for a reason that no window explains", [fiveHours(), week()], 3, "exhausted"],
])("an exhausted plan %s", (_, meters, minutes, state) => {
  expect(readPlan(meters, "exhausted", minutes * minute).state).toBe(state);
});

test("a refresh after the reset gives the new window", () => {
  const before = { backendId: "claude-code" as const, pools: [plan([fiveHours(full)], "exhausted")], receivedAt };
  const now = receivedAt + 4 * minute;
  expect(readQuota(before, now).account).toMatchObject({ state: "unknown", meters: [{ usedPercent: null }] });
  // An answer that still describes the old window proves nothing, however new it is.
  expect(readQuota({ ...before, receivedAt: now }, now).account).toMatchObject({ state: "unknown", meters: [{ usedPercent: null }] });
  const after = { ...before, pools: [plan([fiveHours({ usedPercent: 0, resetsAt: "2030-01-01T17:03:00.000Z" })])], receivedAt: now };
  expect(readQuota(after, now).account).toMatchObject({ state: "available", meters: [{ usedPercent: 0 }] });
});

test("an old snapshot keeps its values, but no longer counts as current", () => {
  const codex = [{ ...plan([week()]), poolId: "codex" }];
  expect(read("codex", codex, 5 * minute).account?.meters[0]?.freshness).toBe("current");
  expect(read("codex", codex, 5 * minute + 1).account?.meters[0]?.freshness).toBe("stale");
  expect(readPlan([week()], "available", 17 * minute).meters[0]).toMatchObject({ usedPercent: 12, freshness: "current" });
  for (const age of [17 * minute + 1, -1]) {
    expect(readPlan([week()], "available", age)).toMatchObject({ state: "unknown", meters: [{ usedPercent: null, lastUsedPercent: 12, resetsAt: later, freshness: "stale" }] });
  }
  expect(readPlan([week(full)], "exhausted", 18 * minute).state).toBe("unknown");
  expect(read("claude-code", [plan([week()])], 6 * minute, 5 * minute).account?.state).toBe("unknown");
});

test.each([
  ["left out, with room", null, 30, "unknown"],
  ["left out, with a full window", null, 100, "exhausted"],
  // Codex can allow more usage although a window is full.
  ["available, with a full window", "available", 100, "available"],
  ["unavailable", "unavailable", 30, "unavailable"],
  ["a word from a later version", "paused", 30, "unavailable"],
])("a pool state that is %s", (_, state, usedPercent, expected) => {
  expect(readPlan([week({ usedPercent })], state).state).toBe(expected);
});

test("a meter status from a later version is unknown", () => {
  expect(readPlan([week({ status: "odd" })]).meters[0]?.lastStatus).toBeNull();
});
