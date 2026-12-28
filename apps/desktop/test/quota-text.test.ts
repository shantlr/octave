import type { AgentQuota, QuotaMeterReport } from "@octave/contracts";
import { expect, test } from "vitest";
import { describeQuota, formatAge, summarizeQuota } from "../src/renderer/quota-text.ts";

const now = new Date(2030, 0, 2, 12, 0).getTime();
const minute = 60_000;
const at = (minutes: number) => new Date(now + minutes * minute).toISOString();
const meter = (change: Partial<QuotaMeterReport> = {}): QuotaMeterReport => ({ meterId: "five_hour", label: "5-hour limit", usedPercent: 38, used: null, limit: null, remaining: null, unit: null, status: null, resetsAt: at(140), window: "PT5H", ...change });
const claude = (meters: QuotaMeterReport[], { state = "available" as string | null, age = 1, failedAt = null as number | null, others = [] as { poolId: string; label: string | null; state: string | null; meters: QuotaMeterReport[] }[] } = {}): AgentQuota => ({
  backendId: "claude-code",
  snapshot: { pools: [{ poolId: "plan", label: "Plan usage", state, meters }, ...others], receivedAt: now - age * minute },
  failedAt,
});

test("a recent report says what is left and when it starts again", () => {
  const { state, limits, note } = describeQuota(claude([meter(), meter({ meterId: "seven_day", label: "Weekly limit", usedPercent: 71.6, resetsAt: at(3 * 24 * 60) })]), now);
  expect(state).toBe("Available");
  expect(limits).toEqual([
    { id: "-five_hour", label: "5-hour limit", value: "62% left", reset: "Resets 14:20", left: 62, isOld: false },
    { id: "-seven_day", label: "Weekly limit", value: "28% left", reset: "Resets Sat 12:00", left: expect.closeTo(28.4), isOld: false },
  ]);
  expect(note).toBe("Reported 1 min ago.");
});

test("used up, almost used up, untouched and not reported are four different things", () => {
  const values = [meter({ usedPercent: 100 }), meter({ usedPercent: 97, status: "exceeded" }), meter({ usedPercent: 99.7 }), meter({ usedPercent: 0 }), meter({ usedPercent: null }), meter({ usedPercent: -4 })];
  const { state, limits } = describeQuota(claude(values, { state: "exhausted" }), now);
  expect(state).toBe("Used up");
  expect(limits.map(({ value, left }) => [value, left])).toEqual([["Used up", 0], ["Used up", 0], ["Under 1% left", expect.closeTo(0.3)], ["100% left", 100], ["Not reported", null], ["Not reported", null]]);
});

test("an old report is never shown as the current one", () => {
  const { state, limits, note } = describeQuota(claude([meter(), meter({ usedPercent: 100 })], { state: "exhausted", age: 45 }), now);
  expect(state).toBe("Last known");
  expect(limits.map(({ value, isOld }) => [value, isOld])).toEqual([["Was 62% left", true], ["Was used up", true]]);
  expect(note).toBe("Reported 45 min ago, so it can have changed.");
});

test("a limit that started again is neither full nor empty", () => {
  const { state, limits, note } = describeQuota(claude([meter({ usedPercent: 100, resetsAt: at(-1) })], { state: "exhausted", age: 2 }), now);
  expect(state).toBe("Unknown");
  expect(limits).toEqual([{ id: "-five_hour", label: "5-hour limit", value: "Was used up", reset: "Started again 11:59", left: null, isOld: true }]);
  expect(note).toContain("A limit has started again since then.");
});

test.each<[string, AgentQuota | undefined, string, string]>([
  ["nobody asked yet", undefined, "Not known yet", "checks limits automatically"],
  ["signed out", { backendId: "codex", snapshot: null, failedAt: null }, "Not known yet", "checks limits automatically"],
  ["could not say", { backendId: "codex", snapshot: null, failedAt: now - 3 * minute }, "Unknown", "could not say it 3 min ago"],
  ["no data", { backendId: "claude-code", snapshot: { pools: [], receivedAt: now }, failedAt: null }, "Not reported", "gave no data"],
  ["no numbers", claude([]), "Available", "does not say how much is left"],
  ["an unknown state", claude([], { state: null }), "Unknown", "does not say how much is left"],
  ["only paid credits", { backendId: "claude-code", snapshot: { pools: [{ poolId: "extra_usage", label: null, state: "available", meters: [] }], receivedAt: now }, failedAt: null }, "Not reported", "Nothing was said about the subscription"],
])("%s", (_, quota, state, note) => {
  const text = describeQuota(quota, now);
  expect(text).toMatchObject({ state, limits: [] });
  expect(text.note).toContain(note);
});

test("current numbers without a verdict of the agent speak for themselves", () => {
  expect(describeQuota(claude([meter()], { state: null }), now)).toMatchObject({ state: "", limits: [{ value: "62% left" }] });
});

test("a later failure keeps the last values and says so", () => {
  expect(describeQuota(claude([meter()], { failedAt: now }), now)).toMatchObject({ state: "Available", limits: [{ value: "62% left" }], note: expect.stringContaining("could not say it again") });
});

test("limits without a name are named by their length, and a model's own limit names the model", () => {
  const codex: AgentQuota = {
    backendId: "codex",
    snapshot: { receivedAt: now, pools: [{ poolId: "codex", label: null, state: "available", meters: [meter({ meterId: "primary", label: null }), meter({ meterId: "secondary", label: null, window: "P7D", resetsAt: null }), meter({ meterId: "other", label: null, window: null })] }] },
    failedAt: null,
  };
  expect(describeQuota(codex, now).limits.map(({ label, reset }) => [label, reset])).toEqual([["5-hour limit", "Resets 14:20"], ["Weekly limit", "Reset time not reported"], ["other", "Resets 14:20"]]);
  const opus = claude([], { others: [{ poolId: "seven_day_opus", label: "Opus weekly", state: "exhausted", meters: [meter({ label: "Weekly limit", usedPercent: 100 })] }] });
  expect(describeQuota(opus, now)).toMatchObject({ state: "Available", limits: [{ label: "Opus · Weekly limit", value: "Used up" }] });
});

test.each([[-1, "at an unknown time"], [0, "just now"], [59, "59 min ago"], [60, "1 h ago"], [47 * 60, "47 h ago"], [72 * 60, "3 days ago"]])("%i minutes of age", (minutes, text) => {
  expect(formatAge(now - minutes * minute, now)).toBe(text);
});

test("the sidebar shows the tightest current plan window and explains its pace", () => {
  const weekly = meter({ meterId: "seven_day", window: "P7D", usedPercent: 59, resetsAt: at(60 * 60) });
  const model = { poolId: "seven_day_opus", label: "Opus weekly", state: "exhausted", meters: [meter({ usedPercent: 100 })] };
  const summary = summarizeQuota(claude([meter(), weekly], { others: [model] }), now);
  expect(summary).toMatchObject({ percent: "41%", selected: { label: "Weekly", reset: "Resets in 2d 12h" }, pace: { title: "Under pace" } });
  expect(summary.details).toHaveLength(3);
  const high = summarizeQuota(claude([weekly, meter({ usedPercent: 68, resetsAt: at(150) })]), now);
  expect(high).toMatchObject({ percent: "32%", selected: { label: "5 hours", reset: "Resets in 2h 30m" }, pace: { title: "High usage" } });
});

test.each([
  [0, "under", "Under pace"], [10, "under", "Under pace"],
  [11, "on-pace", "On pace"], [15, "on-pace", "On pace"],
  [16, "slightly-over", "Slightly over pace"], [18, "slightly-over", "Slightly over pace"], [19, "slightly-over", "Slightly over pace"],
  [20, "over", "Over pace"], [24, "over", "Over pace"],
  [25, "high", "High usage"], [99, "high", "High usage"],
])("%i%% used after 15%% of a window is %s", (usedPercent, tone, title) => {
  const week = 7 * 24 * 60;
  // Up to half a point to either side, the explanation still says 15%.
  for (const elapsed of [0.146, 0.15, 0.154]) {
    const { pace } = summarizeQuota(claude([meter({ window: "P7D", usedPercent, resetsAt: at(week * (1 - elapsed)) })]), now);
    expect(pace).toEqual({ tone, title, explanation: `You’ve used ${usedPercent}% of the weekly limit with 15% of the week elapsed.` });
  }
  const { pace } = summarizeQuota(claude([meter({ usedPercent, resetsAt: at(300 * 0.85) })]), now);
  expect(pace).toEqual({ tone, title, explanation: `You’ve used ${usedPercent}% with 15% of the 5-hour window elapsed.` });
});

test("the sidebar distinguishes old or missing data from an empty limit", () => {
  expect(summarizeQuota(claude([meter()], { age: 15 }), now).percent).toBe("62%");
  for (const quota of [undefined, claude([meter()], { age: 18 }), claude([meter()], { failedAt: now }), claude([meter({ resetsAt: at(-1) })]), claude([meter({ usedPercent: null })])]) {
    expect(summarizeQuota(quota, now)).toMatchObject({ left: null, percent: "—", pace: undefined });
  }
  expect(summarizeQuota(claude([meter({ usedPercent: 99.7, resetsAt: null })]), now)).toMatchObject({ percent: "<1%", pace: undefined });
  expect(summarizeQuota(claude([meter({ status: "exceeded" })]), now)).toMatchObject({ percent: "0%", pace: { tone: "high", title: "Used up" } });
});
