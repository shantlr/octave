import { setTimeout as delay } from "node:timers/promises";
import { replay, type PlaybackEvent } from "./auth-trace.ts";
import { claudeScenarios } from "./claude-scenarios.ts";
import { codexScenarios } from "./codex-scenarios.ts";

// Offline playback never starts Docker, SSH or an agent.
const [name = "browser", option] = process.argv.slice(2);
const scenarios = { ...codexScenarios, "claude-browser": claudeScenarios.browser };
const scenario = Object.entries(scenarios).find(([key]) => key === name)?.[1];
if (!scenario || (option && option !== "--fast") || process.argv.length > 4) {
  throw Error("Choose " + Object.keys(scenarios).join(", ") + " and optionally --fast");
}

console.log("Offline replay (" + scenario.source + ") " + name);
const events: readonly PlaybackEvent[] = scenario.events;
let elapsed = 0;
let index = 0;
await replay(events, (step, exit) => {
  elapsed += events[index++]!.ms;
  console.log(elapsed + " ms", step, "exit", exit);
}, option === "--fast" ? 0 : 1);
console.log("Recorded or simulated outcome: " + scenario.outcome);
if ("subscription" in scenario) {
  const { ms, state } = scenario.subscription;
  if (!option) await delay(ms);
  console.log(elapsed + ms + " ms", "subscription", state);
}
