import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test } from "vitest";
import { runnerNode } from "../src/runtime.ts";

const root = join(import.meta.dirname, "../../..");
const lock = JSON.parse(readFileSync(join(import.meta.dirname, "../runtime/package-lock.json"), "utf8")) as { packages: Record<string, { version?: string; integrity?: string; libc?: string[]; dependencies?: Record<string, string> }> };

test("a runner gets the Node of the app", () => {
  const electron = createRequire(join(root, "apps/desktop/package.json"))("electron") as string;
  const version = execFileSync(electron, ["-p", "process.versions.node"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" });
  expect(runnerNode.version).toBe(version.trim());
});

test("a runner gets the adapters and agents of this Mac", () => {
  const wanted = (JSON.parse(readFileSync(join(root, "packages/agent-acp/package.json"), "utf8")) as { dependencies: Record<string, string> }).dependencies;
  const adapters = Object.keys(lock.packages[""]!.dependencies!);
  expect(adapters).toHaveLength(2);
  for (const name of adapters) expect(lock.packages[`node_modules/${name}`]!.version).toBe(wanted[name]);
  const pinned = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
  for (const name of ["@openai/codex", "@anthropic-ai/claude-agent-sdk"]) {
    const { version, integrity } = lock.packages[`node_modules/${name}`]!;
    expect(pinned).toContain(`'${name}@${version}'`);
    expect(pinned).toContain(integrity);
  }
});

test("every package is checked, and only the matching build of an agent is loaded", () => {
  const packages = Object.entries(lock.packages).filter(([path]) => path !== "");
  expect(packages.filter(([, { integrity }]) => !integrity)).toEqual([]);
  const builds = packages.filter(([path]) => /claude-agent-sdk-linux-/.test(path));
  expect(builds.length).toBeGreaterThan(0);
  expect(builds.filter(([, { libc }]) => !libc).map(([path]) => path)).toEqual([]);
});
