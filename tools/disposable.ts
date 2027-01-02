import { holding, startPrivateRun } from "./private-run.ts";

/**
 * Runs a Node program with a temporary folder of its own, which goes when the program ends or is killed:
 *
 *     node tools/disposable.ts tests/support/usage-demo.ts
 */
const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Name the program to run.");
  process.exit(1);
}
let code = 1;
try {
  await holding(async (hold) => {
    const run = await startPrivateRun();
    hold(run.finish);
    code = await run.run(args);
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  code ||= 1;
}
process.exit(code);
