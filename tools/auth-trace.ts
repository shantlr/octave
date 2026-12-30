import { setTimeout as delay } from "node:timers/promises";

export const steps = ["detect", "install", "status", "browser-login", "recheck"] as const;
export type Step = typeof steps[number];
export type AuthEvent<S extends string = Step> = { step: S; ms: number; exit: number | null };
// Earlier captures remain playable without enabling device login in the recorder.
export type PlaybackEvent = AuthEvent<Step | "device-login">;
type Outcome = "installed" | "installation-failed" | "signed-in" | "not-confirmed" | "unreachable" | "check-failed";
const subscriptionStates = ["verified", "signed-in", "signed-out", "other-account", "timeout", "offline", "missing", "check-failed"] as const;
export interface Trace {
  provider: "codex" | "claude";
  mode: "rehearsal" | "preflight" | "live";
  events: AuthEvent[];
  outcome: Outcome;
  /** Absent on older recordings and when sign-in was not confirmed. */
  subscription?: { state: typeof subscriptionStates[number]; ms: number };
}

export async function checkSubscription(check: () => Promise<unknown>): Promise<NonNullable<Trace["subscription"]>> {
  const start = performance.now();
  const reply = await check().catch(() => "offline");
  // SSH replies are untrusted. Never record the raw reply or error.
  const state = subscriptionStates.find(value => value === reply) ?? "check-failed";
  return { state, ms: Math.round(performance.now() - start) };
}

// Only the process exit status crosses the boundary. In particular, never attach
// a child-process result, thrown error, terminal bytes or a CLI log to an event.
export async function observe(mode: Trace["mode"], run: (step: Step) => number | null | Promise<number | null>, provider: Trace["provider"] = "codex"): Promise<Trace> {
  const events: AuthEvent[] = [];
  const finish = (outcome: Outcome): Trace => ({ provider, mode, events, outcome });
  const record = async (step: Step) => {
    const start = performance.now();
    const code = await run(step);
    const exit = typeof code === "number" && Number.isInteger(code) && code >= 0 && code <= 255 ? code : null;
    events.push({ step, ms: Math.round(performance.now() - start), exit });
    return exit;
  };
  const lost = (exit: number | null) => exit === null || exit === 255;
  // Retry read-only probes. A failed install or approval can have succeeded
  // before the SSH channel closed, so always probe before deciding what to do.
  async function check(step: "detect" | "status" | "recheck") {
    let code = await record(step);
    for (let retry = 0; retry < 2 && (lost(code) || code === 124); retry++) {
      if (mode !== "rehearsal") await delay(1000 * (retry + 1));
      code = await record(step);
    }
    return code;
  }
  let detected = await check("detect");
  if (detected === 1) {
    await record("install");
    detected = await check("detect");
  }
  if (detected !== 0) return finish(lost(detected) ? "unreachable" : "installation-failed");
  const status = await check("status");
  if (status === 0) return finish("signed-in");
  if (status !== 1) return finish(lost(status) ? "unreachable" : "check-failed");
  if (mode === "preflight") return finish("installed");
  await record("browser-login");
  const result = await check("recheck");
  return finish(result === 0 ? "signed-in" : lost(result) ? "unreachable" : result === 1 ? "not-confirmed" : "check-failed");
}

// Rebuild fixture events from allowlisted fields, even when importing a hand-edited trace.
export async function replay<S extends PlaybackEvent["step"]>(
  events: readonly AuthEvent<S>[],
  emit: (step: S, exit: number | null) => void,
  pace = 1,
) {
  for (const { step, ms, exit } of events) {
    if (!(step === "device-login" || steps.some(known => known === step)) || !Number.isSafeInteger(ms) || ms < 0 ||
        (exit !== null && (!Number.isInteger(exit) || exit < 0 || exit > 255))) throw Error("Invalid authentication event");
    if (pace > 0) await delay(ms * pace);
    emit(step, exit);
  }
}
