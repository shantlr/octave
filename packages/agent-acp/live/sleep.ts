import { reportSleep } from "../../../tools/test-sleep.ts";
import { waits } from "../src/ledger.ts";

/** Whoever imports this says at its end when the Mac slept meanwhile, also after an error. */
const start = performance.timeOrigin;
// Node itself prints an error after everything else, and the notice would be above it.
process.once("uncaughtException", (error) => {
  console.error(error);
  process.exit(1);
});
process.once("exit", () => reportSleep(start, waits));
