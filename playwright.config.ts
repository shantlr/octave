import { defineConfig } from "@playwright/test";
import { testRun } from "./tests/support/test-run.ts";

export default defineConfig({
  testDir: "tests/scenarios",
  outputDir: `${testRun().root}/playwright`,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 6,
  forbidOnly: true,
  reporter: "list",
});
