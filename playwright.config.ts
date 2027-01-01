import { defineConfig } from "@playwright/test";
import { testRun } from "./tests/support/test-run.ts";
import { holdTransforms } from "./tools/transform-cache.ts";

// Each worker reads this file as well, and can outlive the run that started it.
holdTransforms();

export default defineConfig({
  testDir: "tests/scenarios",
  outputDir: `${testRun().root}/playwright`,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: testRun().workers,
  forbidOnly: true,
  reporter: [["list"], ["./tests/support/timing.ts"]],
});
