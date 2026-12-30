import type { AuthEvent, PlaybackEvent, Trace } from "./auth-trace.ts";

// Only timings and exit codes from the disposable host. Durations include SSH.
// A successful status means the CLI reported a login, not a billing decision.
const browser = [
  { step: "detect", ms: 101, exit: 1 },
  { step: "install", ms: 4309, exit: 0 },
  { step: "detect", ms: 129, exit: 0 },
  { step: "status", ms: 132, exit: 1 },
  { step: "browser-login", ms: 5657, exit: 0 },
  { step: "recheck", ms: 137, exit: 0 },
] as const satisfies readonly AuthEvent[];

const [missing, install, installed, signedOut, login, confirmed] = browser;

export const codexScenarios = {
  browser: {
    source: "recorded", events: browser, outcome: "signed-in",
    subscription: { state: "verified", ms: 2204 },
  },
  // The trace alone cannot distinguish a browser policy refusal from a lost SSH session.
  "device-unconfirmed": {
    source: "recorded",
    events: [
      { step: "detect", ms: 109, exit: 1 },
      { step: "install", ms: 5453, exit: 0 },
      { step: "detect", ms: 142, exit: 0 },
      { step: "status", ms: 141, exit: 1 },
      { step: "device-login", ms: 121310, exit: 255 },
      { step: "recheck", ms: 173, exit: 1 },
    ],
    outcome: "not-confirmed",
  },
  "lost-confirmation": {
    source: "simulated",
    events: [missing, install, installed, signedOut, { ...login, exit: 255 }, confirmed],
    outcome: "signed-in",
  },
  "unconfirmed": {
    source: "simulated",
    events: [installed, signedOut, login, { ...confirmed, exit: 1 }],
    outcome: "not-confirmed",
  },
} as const satisfies Record<string, {
  source: "recorded" | "simulated";
  events: readonly PlaybackEvent[];
  outcome: Trace["outcome"];
  subscription?: Trace["subscription"];
}>;
