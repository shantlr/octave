import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import react from "@vitejs/plugin-react";
import { build, type InlineConfig, type Plugin, type Rolldown } from "vite";
import { desktopRoot, repositoryRoot } from "./launch.ts";

const source = join(desktopRoot, "src");

export function rendererConfig(): InlineConfig {
  return {
    configFile: false,
    root: join(source, "renderer"),
    base: "./",
    logLevel: "warn",
    plugins: [react(), contentSecurityPolicy()],
    server: { fs: { allow: [repositoryRoot] } },
  };
}

function contentSecurityPolicy(): Plugin {
  return {
    name: "octave-content-security-policy",
    transformIndexHtml(_html, { server }) {
      // A preview of a mockup takes over this policy and adds its own. Fonts are only for those.
      // Hot reload needs an inline script, inline styles and a socket to its own server.
      const content = server
        ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:*"
        : "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:";
      return [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: content + "; media-src octave-video:; frame-src octave-studio: 'self'" }, injectTo: "head-prepend" }];
    },
  };
}

/** The script that finds elements inside a mockup, as text. The main process adds it to a page, and never runs it itself. */
function studioInspector(): Plugin {
  const name = "virtual:studio-inspector";
  const folder = join(source, "renderer/studio");
  return {
    name: "octave-studio-inspector",
    resolveId: (id) => (id === name ? `\0${name}` : undefined),
    async load(id) {
      if (id !== `\0${name}`) return undefined;
      for (const file of ["inspector.ts", "drawing-loop.ts", "page-tweaks.ts", "inspector-frame.ts"]) this.addWatchFile(join(folder, file));
      const built = (await build({
        configFile: false,
        logLevel: "warn",
        build: { write: false, minify: false, target: "chrome140", lib: { entry: join(folder, "inspector-frame.ts"), formats: ["iife"], name: "octaveStudioInspector" } },
      })) as Rolldown.RolldownOutput[];
      return `export default ${JSON.stringify(built[0]!.output[0].code)};`;
    },
  };
}

function processConfig(outDir: string, watch: boolean, input: Record<string, string>, output: Rolldown.OutputOptions): InlineConfig {
  return {
    configFile: false,
    root: desktopRoot,
    logLevel: "warn",
    plugins: [studioInspector()],
    ssr: { noExternal: true },
    build: {
      ssr: true,
      outDir,
      emptyOutDir: false,
      target: "node24",
      watch: watch ? {} : null,
      rolldownOptions: { input, external: ["electron", "node-pty"], output },
    },
  };
}

function processConfigs(outDir: string, watch: boolean) {
  return [
    processConfig(outDir, watch, { main: join(source, "main/main.ts"), core: join(source, "core/entry.ts"), runner: join(source, "core/runner.ts") }, { format: "es", entryFileNames: "[name].js", chunkFileNames: "chunks/[name].js" }),
    // A sandboxed preload script must be a single CommonJS file.
    processConfig(outDir, watch, { preload: join(source, "preload/preload.ts") }, { format: "cjs", entryFileNames: "preload.cjs" }),
  ];
}

function prepare(outDir: string) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  copyFileSync(join(repositoryRoot, "packages/core/src/runners/worker.py"), join(outDir, "worker.py"));
  copyFileSync(join(repositoryRoot, "docs/brand/octave-app-icon.png"), join(outDir, "icon.png"));
}

/** A complete build that needs no server. */
export async function buildDesktop(outDir: string) {
  prepare(outDir);
  try {
    await Promise.all([build({ ...rendererConfig(), build: { outDir: join(outDir, "renderer"), emptyOutDir: false, rolldownOptions: { input: join(source, "renderer", "index.html") } } }), ...processConfigs(outDir, false).map((config) => build(config))]);
  } catch (error) {
    // Half a build would start without a window.
    rmSync(outDir, { recursive: true, force: true });
    throw error;
  }
}

/** Builds everything except the renderer, and again after each change. Resolves after the first build. */
export async function watchProcesses(outDir: string, onRebuilt: () => void) {
  prepare(outDir);
  const watchers = (await Promise.all(processConfigs(outDir, true).map((config) => build(config)))) as Rolldown.RolldownWatcher[];
  await Promise.all(
    watchers.map(
      (watcher) =>
        new Promise<void>((resolve, reject) => {
          let isFirst = true;
          let hasFailed = false;
          watcher.on("event", (event) => {
            if (event.code === "START") hasFailed = false;
            if (event.code === "ERROR") {
              hasFailed = true;
              console.error(event.error.message);
              if (isFirst) reject(event.error);
            }
            // END also follows an error. The running Octave then keeps the last working build.
            if (event.code !== "END" || hasFailed) return;
            if (!isFirst) onRebuilt();
            isFirst = false;
            resolve();
          });
        }),
    ),
  );
  return () => Promise.all(watchers.map((watcher) => watcher.close()));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await buildDesktop(join(desktopRoot, "out", "build"));
  console.log("Built apps/desktop/out/build. Start it with pnpm start.");
}
