import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // node:sqlite still announces itself as experimental.
    execArgv: ["--disable-warning=ExperimentalWarning"],
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
  },
});
