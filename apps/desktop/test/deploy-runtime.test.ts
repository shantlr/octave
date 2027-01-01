import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { deployRuntime } from "../../../tools/deploy-runtime.ts";

test("offline deploy leaves the development install intact and the runtime independent of staging", () => {
  const root = mkdtempSync(join(tmpdir(), "deploy-"));
  try {
    const write = (file: string, value: string) => writeFileSync(join(root, file), value);
    for (const dir of ["apps/desktop", "packages/helper", "packages/dev", "patches", "out"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    write("pnpm-workspace.yaml", "packages: [apps/*, packages/*]\n");
    write("package.json", JSON.stringify({
      private: true, devDependencies: { dev: "workspace:*" },
      scripts: { postinstall: 'node -e "require.resolve(\'dev/package.json\')"' },
    }));
    write("apps/desktop/package.json", JSON.stringify({
      name: "@octave/desktop", dependencies: { helper: "workspace:*" }, devDependencies: { dev: "workspace:*" },
    }));
    for (const name of ["helper", "dev"]) write(`packages/${name}/package.json`, JSON.stringify({ name, version: "1.0.0" }));
    execFileSync("pnpm", ["install", "--offline", "--no-frozen-lockfile"], { cwd: root });
    const snapshot = () => ["package.json", "pnpm-lock.yaml", "node_modules/.pnpm-workspace-state-v1.json"]
      .map((file) => readFileSync(join(root, file), "utf8"));
    const before = snapshot();
    write("packages/helper/index.js", "module.exports = 42");
    const staging = mkdtempSync(join(root, "out/package-"));
    const modules = join(root, "out/node_modules");
    renameSync(deployRuntime(root, staging), modules);
    rmSync(staging, { recursive: true });
    expect(snapshot()).toEqual(before);
    expect(existsSync(join(modules, "dev"))).toBe(false);
    expect(readFileSync(join(modules, "helper/index.js"), "utf8")).toBe("module.exports = 42");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
