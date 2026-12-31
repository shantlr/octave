import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { collectSleep } from "./test-sleep.ts";

const usage = "pnpm check [file.test.ts|file.test.tsx ...] [--scenario name ...] [--grep pattern] [--headed] [--finish [--live name ...]]";

export function checkPlan(args: string[]) {
  const { positionals, values } = parseArgs({
    args, allowPositionals: true,
    options: {
      scenario: { type: "string", multiple: true },
      grep: { type: "string" },
      headed: { type: "boolean" },
      finish: { type: "boolean" },
      live: { type: "string", multiple: true },
    },
  });
  const files = [...new Set(positionals)];
  const scenarios = [...new Set(values.scenario)];
  const live = [...new Set(values.live)];
  if (files.some((file) => !/\.test\.tsx?$/.test(file) || file.startsWith("-"))) throw new Error("Specify focused test files ending in .test.ts or .test.tsx.");
  if (values.grep !== undefined && !values.grep.trim()) throw new Error("Specify a nonempty Electron test pattern.");
  if (values.headed && !scenarios.length && !values.grep) throw new Error("--headed needs --scenario or --grep.");
  if (live.length && !values.finish) throw new Error("Live checks require --finish.");
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const job of live) {
    const name = job.split(" ")[0];
    if (name === "all" || !Object.hasOwn(scripts, `live:${name}`)) throw new Error(`Unknown live check: ${job}`);
  }

  const steps: string[][] = [];
  if (files.length) steps.push(["test", ...files]);
  if (scenarios.length || values.grep) {
    steps.push(["test:e2e", ...scenarios.flatMap((name) => ["--scenario", name]), ...(values.grep ? ["--grep", values.grep] : []), ...(values.headed ? ["--headed"] : [])]);
  }
  if (values.finish) steps.push(["lint"], ["typecheck"], ["test"]);
  if (live.length) steps.push(["live:all", ...live]);
  if (!steps.length) throw new Error(usage);
  return steps;
}

if (import.meta.main) {
  if (process.argv.includes("--help")) {
    console.log(usage);
    process.exit(0);
  }
  const start = performance.now();
  const sleep: string[] = [];
  try {
    for (const args of checkPlan(process.argv.slice(2))) {
      const began = performance.now();
      const collected = collectSleep();
      const result = spawnSync("pnpm", ["run", ...args], { stdio: "inherit", env: collected.env });
      sleep.push(...collected.take().map((notice) => `[check] ${args.join(" ")}: ${notice}`));
      if (result.error) throw result.error;
      const elapsed = ((performance.now() - began) / 1000).toFixed(1);
      console.log(`[check] ${args.join(" ")} took ${elapsed}s`);
      if (result.status !== 0) {
        process.exitCode = result.status ?? 1;
        break;
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
  console.log(`[check] Total ${((performance.now() - start) / 1000).toFixed(1)}s`);
  // Again, because the end of that step can be far above.
  for (const notice of sleep) console.error(notice);
}
