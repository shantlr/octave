import { join } from "node:path";
import { build, type InlineConfig } from "vite";
import { rendererConfig } from "../../../../tools/build.ts";
import { desktopRoot } from "../../../../tools/launch.ts";

/** Below `apps/desktop`, because the native module of the terminal is found from there and not bundled. */
export async function buildTerminalHost(outDir: string) {
  const processConfig = (name: string, format: "es" | "cjs", file: string): InlineConfig => ({
    configFile: false,
    root: desktopRoot,
    logLevel: "warn",
    ssr: { noExternal: true },
    build: { ssr: true, outDir, emptyOutDir: false, target: "node24", rolldownOptions: { input: { [name]: join(import.meta.dirname, `${name}.ts`) }, external: ["electron", "node-pty"], output: { format, entryFileNames: file } } },
  });
  await Promise.all([
    build({ ...rendererConfig(), root: join(import.meta.dirname, "page"), build: { outDir: join(outDir, "page"), emptyOutDir: false, target: "esnext" } }),
    build(processConfig("main", "es", "main.js")),
    build(processConfig("preload", "cjs", "preload.cjs")),
  ]);
}
