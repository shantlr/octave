import { expect, test } from "vitest";
import { checkSubscription, observe, replay, type PlaybackEvent } from "../../../tools/auth-trace.ts";
import { codexScenarios } from "../../../tools/codex-scenarios.ts";

test.each(["verified", "signed-in", "timeout", "other-account"])("records %s separately from successful login", async state => {
  const trace = await observe("rehearsal", () => 0);
  trace.subscription = await checkSubscription(async () => state);
  const recorded = JSON.parse(JSON.stringify(trace));
  expect(recorded.outcome).toBe("signed-in");
  expect(recorded.subscription).toEqual({ state, ms: expect.any(Number) });
});

test("unexpected subscription responses and connection errors stay out of recordings", async () => {
  const unexpected = await checkSubscription(async () => ({ state: "verified", email: "private-fixture" }));
  const dropped = await checkSubscription(async () => { throw Error("private-fixture"); });
  expect(unexpected).toEqual({ state: "check-failed", ms: expect.any(Number) });
  expect(dropped).toEqual({ state: "offline", ms: expect.any(Number) });
});

for (const name of ["browser", "lost-confirmation", "unconfirmed"] as const) {
  test("Codex setup follows the " + name + " scenario without repeating authorization", async () => {
    const { events, outcome } = codexScenarios[name];
    const pending = [...events];
    const trace = await observe("rehearsal", step => {
      const expected = pending.shift();
      expect(step).toBe(expected?.step);
      return expected!.exit;
    });
    expect(pending).toHaveLength(0);
    expect(trace.outcome).toBe(outcome);
    expect(trace.events.filter(event => event.step === "browser-login")).toHaveLength(1);
  });
}

test("Claude checks the account after a lost SSH reply and never repeats login", async () => {
  const codes = [0, 1, 255, 124, 0];
  const trace = await observe("rehearsal", () => codes.shift() ?? null, "claude");
  expect(trace.provider).toBe("claude");
  expect(trace.events.map(event => event.step)).toEqual(["detect", "status", "browser-login", "recheck", "recheck"]);
  expect(trace.outcome).toBe("signed-in");
});

test.each([2, 3])("Claude status error %i does not prompt for login or report success", async code => {
  const trace = await observe("rehearsal", step => step === "detect" ? 0 : code, "claude");
  expect(trace.events.map(event => event.step)).toEqual(["detect", "status"]);
  expect(trace.outcome).toBe("check-failed");
});

test("historical device sign-in can be replayed offline with no terminal content", async () => {
  const events = codexScenarios["device-unconfirmed"].events.map(event => ({ ...event, extra: "private-fixture" }));
  const played: unknown[][] = [];
  await replay(events, (...args) => played.push(args), 0);
  expect(played).toEqual([
    ["detect", 1], ["install", 0], ["detect", 0], ["status", 1], ["device-login", 255], ["recheck", 1],
  ]);
});

test("unknown event names cannot reach the playback callback", async () => {
  const invalid = { step: "private-fixture", ms: 1, exit: 0 } as unknown as PlaybackEvent;
  const output: string[] = [];
  await expect(replay([invalid], step => output.push(step), 0)).rejects.toThrow("Invalid authentication event");
  expect(output).toEqual([]);
});
