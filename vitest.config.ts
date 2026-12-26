import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // node:sqlite still announces itself as experimental.
    execArgv: ["--disable-warning=ExperimentalWarning"],
    // Many tests start real programs, which takes longer while all files run at once. Their own waits end earlier.
    testTimeout: 60_000,
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
  },
});
