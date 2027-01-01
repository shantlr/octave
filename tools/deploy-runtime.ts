import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export function deployRuntime(root: string, staging: string) {
  // pnpm 11 records --prod in the invoking workspace even when the deploy target is elsewhere.
  const workspace = join(staging, "workspace");
  mkdirSync(workspace);
  // Electron is already in the bundle. Only the development install has install-electron.
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  delete manifest.scripts.postinstall;
  writeFileSync(join(workspace, "package.json"), JSON.stringify(manifest));
  for (const entry of ["pnpm-workspace.yaml", "pnpm-lock.yaml", "patches", "apps", "packages"]) {
    cpSync(join(root, entry), join(workspace, entry), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path) => !["node_modules", "out", "test-reports"].includes(basename(path)),
    });
  }
  const runtime = join(staging, "runtime");
  execFileSync("pnpm", ["--filter", "@octave/desktop", "deploy", "--legacy", "--prod", "--offline", runtime], {
    cwd: workspace, stdio: "inherit",
  });
  return join(runtime, "node_modules");
}
