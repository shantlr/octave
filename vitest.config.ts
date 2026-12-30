import { availableParallelism } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";

// New files stay in integration until we know they can run without external programs.
const all = ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "apps/*/test/**/*.test.tsx"];
const fast = [
  "packages/contracts/test/**/*.test.ts",
  "packages/core/test/{agent-settings,brief*,comments,core,design-comments,decision-evidence,designs,discussion-handoff,ideas,inventory,pricing,provider-switch,steering,store,suggest,usage,workspace}.test.ts",
  "packages/core/test/memory/{capture,end-to-end,older-sessions,recall,reconcile,scope,select,settings}.test.ts",
  "packages/agent-acp/test/{installed,quota-meters,quota-report,shell-rule,steering/steering}.test.ts",
  "apps/desktop/test/{brief-*,bulk-close,canvas-layout,completion-rules,design-comments,flow-layout,graph-layout,image-zoom,inventory,launch-branches,handoff-folder,profile*,quota-text,review-*,studio,submissions,terminal/contract,usage-text,workspace-state}.test.ts",
];
const shared = {
  execArgv: ["--disable-warning=ExperimentalWarning"],
  testTimeout: 60_000,
};

export default defineConfig({
  test: {
    globalSetup: ["./tools/unit-tests.ts"],
    // Each worker can start several Git, shell and agent processes at once.
    // More than half of the cores only makes each of them slower.
    maxWorkers: Math.max(1, Math.min(9, Math.floor(availableParallelism() / 2))),
    projects: [
      { test: { ...shared, name: "fast", include: fast, setupFiles: ["./tools/fast-tests.ts"] } },
      { test: { ...shared, name: "integration", maxConcurrency: 2, include: all, exclude: [...configDefaults.exclude, ...fast] } },
    ],
  },
});
