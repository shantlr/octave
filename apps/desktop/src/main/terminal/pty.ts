import { accessSync, chmodSync, constants, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type * as NodePty from "node-pty";

const require = createRequire(import.meta.url);
let loaded: typeof NodePty | undefined;

/**
 * Loaded with the first terminal, so a broken native module costs the terminal and not the app.
 * The package of node-pty 1.1.0 has its helper for macOS without the right to run, and every start would fail.
 */
export function loadPty(): typeof NodePty {
  if (loaded) return loaded;
  const folder = dirname(require.resolve("node-pty/package.json")).replace("app.asar", "app.asar.unpacked");
  const helper = join(folder, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
  if (existsSync(helper)) {
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      chmodSync(helper, 0o755);
    }
  }
  return (loaded = require("node-pty") as typeof NodePty);
}
