import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./tools/unit-tests.ts"],
    // Each worker can start several Git, shell and agent processes at once.
    // More than half of the cores only makes each of them slower.
    maxWorkers: Math.max(1, Math.min(9, Math.floor(availableParallelism() / 2))),
    // node:sqlite still announces itself as experimental.
    execArgv: ["--disable-warning=ExperimentalWarning"],
    // Many tests start real programs, which takes longer while all files run at once. Their own waits end earlier.
    testTimeout: 60_000,
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
  },
});
