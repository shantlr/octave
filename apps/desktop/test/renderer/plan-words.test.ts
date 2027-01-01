import type { Implementation } from "@octave/contracts";
import { expect, test } from "vitest";
import { findingsOf, labelOf, type PlanRow } from "../../src/renderer/brief/plan-words.ts";

/** The word for an experiment that shared these reports. */
function word(shares: string[], now: { report?: string; isLive?: boolean; isLoaded?: boolean }, more: object = {}) {
  const run = { status: "started", issue: null, isDropped: false, completion: null, scope: { experiment: { shares: shares.map(findings => ({ findings })) } }, ...more } as unknown as Implementation;
  const row = { node: { type: "experiment" }, run } as unknown as PlanRow;
  return labelOf(row, undefined, findingsOf(row, { report: now.report, isLive: now.isLive ?? false, isLoaded: now.isLoaded ?? true }));
}

test("an experiment is done only while its latest report is shared", () => {
  expect(word([], {})).toBe("Running");
  expect(word([], { report: "Slower." })).toBe("Findings ready");
  expect(word(["Slower."], { report: "Slower." })).toBe("✓ Done");
  expect(word(["Slower."], { report: "Faster." })).toBe("Findings ready");
  expect(word(["Slower.", "Faster."], { report: "Faster." })).toBe("✓ Done");
});

test("an earlier share never makes an experiment done by itself", () => {
  expect(word(["Slower."], { isLive: true })).toBe("Running");
  expect(word(["Slower."], { isLoaded: false })).toBe("Findings not loaded");
  // Messages that cannot be read count as loaded, and hold no report.
  expect(word(["Slower."], {})).toBe("Findings not loaded");
});

test("what stopped an experiment is named until it has a report", () => {
  expect(word([], { isLoaded: false }, { status: "setup-failed" })).toBe("Setup failed");
  expect(word(["Slower."], { report: "Slower." }, { status: "blocked" })).toBe("✓ Done");
});
