import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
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
        ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: octave-studio:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:*"
        : "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: octave-studio:; font-src data:";
      return [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: content + "; media-src octave-video:; frame-src octave-studio: octave-pdf: 'self'" }, injectTo: "head-prepend" }];
    },
  };
}

/** Collects every file that goes into a build. Watching does not need them. */
function collectFiles(files: Set<string>): Plugin {
  return {
    name: "octave-collect-files",
    buildEnd() {
      for (const id of this.getModuleIds()) {
        const file = id.replace(/\?.*$/, "");
        if (isAbsolute(file)) files.add(file);
      }
    },
  };
}

/** Scripts for the inside of a mockup, as text. The main process gives them to a page, and never runs them itself. */
const pageScripts = {
  /** Finds elements while someone comments. */
  "virtual:studio-inspector": { entry: "inspector-frame.ts", files: ["inspector.ts", "drawing-loop.ts", "page-tweaks.ts", "inspector-frame.ts"], global: "octaveStudioInspector" },
  /** Lists what is on a page when its picture is taken. */
  "virtual:studio-outline": { entry: "outline-collector.ts", files: ["outline-collector.ts"], global: "octaveStudioOutline" },
};

function studioScripts(files?: Set<string>): Plugin {
  const folder = join(source, "renderer/studio");
  return {
    name: "octave-studio-scripts",
    resolveId: (id) => (Object.hasOwn(pageScripts, id) ? `\0${id}` : undefined),
    async load(id) {
      const script = pageScripts[id.slice(1) as keyof typeof pageScripts];
      if (!id.startsWith("\0") || !script) return undefined;
      for (const file of script.files) this.addWatchFile(join(folder, file));
      const built = (await build({
        configFile: false,
        logLevel: "warn",
        plugins: files ? [collectFiles(files)] : [],
        build: { write: false, minify: false, target: "chrome140", lib: { entry: join(folder, script.entry), formats: ["iife"], name: script.global } },
      })) as Rolldown.RolldownOutput[];
      return `export default ${JSON.stringify(built[0]!.output[0].code)};`;
    },
  };
}

function processConfig(outDir: string, watch: boolean, files: Set<string>, input: Record<string, string>, output: Rolldown.OutputOptions): InlineConfig {
  return {
    configFile: false,
    root: desktopRoot,
    logLevel: "warn",
    plugins: watch ? [studioScripts()] : [studioScripts(files), collectFiles(files)],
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

function processConfigs(outDir: string, watch: boolean, files = new Set<string>()) {
  return [
    processConfig(outDir, watch, files, { main: join(source, "main/main.ts"), core: join(source, "core/entry.ts") }, { format: "es", entryFileNames: "[name].js", chunkFileNames: "chunks/[name].js" }),
    // One file, because Octave also takes it to runners.
    processConfig(outDir, watch, files, { runner: join(repositoryRoot, "packages/agent-runner/src/program.ts") }, { format: "es", entryFileNames: "[name].js", codeSplitting: false }),
    // A sandboxed preload script must be a single CommonJS file.
    processConfig(outDir, watch, files, { preload: join(source, "preload/preload.ts") }, { format: "cjs", entryFileNames: "preload.cjs" }),
  ];
}

/** Where each file comes from that a build takes as it is. */
const copies: Record<string, string> = {
  "worker.py": join(repositoryRoot, "packages/core/src/runners/worker.py"),
  "runner-lock.json": join(repositoryRoot, "packages/agent-runner/runtime/package-lock.json"),
  // Runners get the same patches as this Mac.
  ...Object.fromEntries(readdirSync(join(repositoryRoot, "patches")).filter((name) => name.endsWith(".patch")).map((name) => [`patches/${name}`, join(repositoryRoot, "patches", name)])),
  "icon.png": join(repositoryRoot, "docs/brand/octave-app-icon.png"),
};

function prepare(outDir: string) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const [name, file] of Object.entries(copies)) {
    mkdirSync(dirname(join(outDir, name)), { recursive: true });
    copyFileSync(file, join(outDir, name));
  }
}

/** A complete build that needs no server. Returns the files that went into it. */
export async function buildDesktop(outDir: string): Promise<string[]> {
  const files = new Set<string>(Object.values(copies));
  prepare(outDir);
  try {
    await Promise.all([build({ ...rendererConfig(), plugins: [...rendererConfig().plugins!, collectFiles(files)], build: { outDir: join(outDir, "renderer"), emptyOutDir: false, rolldownOptions: { input: join(source, "renderer", "index.html") } } }), ...processConfigs(outDir, false, files).map((config) => build(config))]);
  } catch (error) {
    // Half a build would start without a window.
    rmSync(outDir, { recursive: true, force: true });
    throw error;
  }
  return [...files];
}

/** Tells what came out of the last build. */
function readOutput() {
  let output = "";
  const plugin: Plugin = {
    name: "octave-read-output",
    generateBundle(_options, bundle) {
      const hash = createHash("sha256");
      for (const [name, file] of Object.entries(bundle).toSorted(([one], [other]) => (one < other ? -1 : 1))) hash.update(name).update("\0").update(file.type === "chunk" ? file.code : file.source).update("\0");
      output = hash.digest("hex");
    },
  };
  return { plugin, last: () => output };
}

/**
 * Builds everything except the renderer, and again after each change. Resolves after the first build. The system can
 * report one change more than once, and reports older ones late when it is busy, so only different code counts.
 */
export async function watchProcesses(outDir: string, onRebuilt: () => void) {
  prepare(outDir);
  const watchers = await Promise.all(
    processConfigs(outDir, true).map(async (config) => {
      const output = readOutput();
      return { watcher: (await build({ ...config, plugins: [...config.plugins!, output.plugin] })) as Rolldown.RolldownWatcher, output };
    }),
  );
  await Promise.all(
    watchers.map(
      ({ watcher, output }) =>
        new Promise<void>((resolve, reject) => {
          let isFirst = true;
          let shown = "";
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
            const isDifferent = output.last() !== shown;
            shown = output.last();
            if (!isFirst && isDifferent) onRebuilt();
            isFirst = false;
            resolve();
          });
        }),
    ),
  );
  return () => Promise.all(watchers.map(({ watcher }) => watcher.close()));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await buildDesktop(join(desktopRoot, "out", "build"));
  console.log("Built apps/desktop/out/build. Start it with pnpm start.");
}
