import type { AuthEvent } from "./auth-trace.ts";

// Elapsed times include SSH. No terminal output or account identifiers.
const browser = [
  { step: "detect", ms: 108, exit: 1 },
  { step: "install", ms: 3101, exit: 0 },
  { step: "detect", ms: 126, exit: 0 },
  { step: "status", ms: 153, exit: 1 },
  { step: "browser-login", ms: 8210, exit: 0 },
  { step: "recheck", ms: 170, exit: 0 },
] as const satisfies readonly AuthEvent[];

export const claudeScenarios = {
  browser: {
    source: "recorded", events: browser, outcome: "signed-in",
    subscription: { state: "verified", ms: 179 },
  },
} as const;
