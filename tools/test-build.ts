import { createHash, randomUUID } from "node:crypto";
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { buildDesktop } from "./build.ts";
import { desktopRoot, repositoryRoot } from "./launch.ts";
import { tryLock } from "./test-lock.ts";

/**
 * Builds for Electron and live tests. A finished build is used again until something that goes into it has changed. Only runs of
 * one checkout share it, because a build loads some packages from its own checkout.
 */
export interface BuildPlan {
  root: string;
  /** Builds are kept here, each in a folder of its own. */
  folder: string;
  node: string;
  /** Makes a build and returns every file that went into it. */
  build(outDir: string): Promise<string[]>;
}

const desktopPlan: BuildPlan = { root: repositoryRoot, folder: join(desktopRoot, "out", "test-builds"), node: process.version, build: buildDesktop };

/** Whatever a build reads from the checkout. A build that reads anything else fails, so this list cannot fall behind. */
const inputs = [
  "apps/*/src", "packages/*/src",
  "docs/brand/octave-app-icon.{png,svg}",
  "packages/agent-runner/runtime/package-lock.json", "patches/*.patch",
  "package.json", "apps/*/package.json", "packages/*/package.json", "pnpm-lock.yaml", "node_modules/.pnpm/lock.yaml",
  "tsconfig*.json",
  "tools/build.ts", "tools/launch.ts", "tools/test-build.ts",
];

const manifestName = "build.json";
/** Besides the current one. Going back to a branch then needs no build either. */
const kept = 2;
const attempts = 3;

interface Manifest {
  key: string;
  builtAt: string;
  /** The content of each file of an installed package that went into the build. */
  packages: Record<string, string>;
}

export interface UsedBuild {
  path: string;
  isReused: boolean;
  /** Until then, or until the process ends, no other run removes the build. */
  release(): void;
}

/** As it was before the first build, because Vite sets it while it builds. */
const mode = process.env["NODE_ENV"] ?? null;

const hash = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");

function inputFiles(root: string) {
  return globSync(inputs, { cwd: root }).flatMap((path) => {
    if (!statSync(join(root, path)).isDirectory()) return [path];
    return readdirSync(join(root, path), { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory() && entry.name !== ".DS_Store").map((entry) => relative(root, join(entry.parentPath, entry.name)));
  }).toSorted();
}

/** Names what a build would contain now. It reads the content, because dates say nothing after a switch of the branch. */
function keyOf({ root, node }: BuildPlan) {
  const content = inputFiles(root).map((path) => [path, hash(readFileSync(join(root, path)))]);
  return hash(JSON.stringify({ node, arch: process.arch, mode, content }));
}

function readManifest(path: string) {
  try {
    return JSON.parse(readFileSync(join(path, manifestName), "utf8")) as Manifest;
  } catch {
    // Not finished, or damaged.
    return undefined;
  }
}

const hasPackages = (root: string, { packages }: Manifest) => Object.entries(packages).every(([path, content]) => existsSync(join(root, path)) && hash(readFileSync(join(root, path))) === content);

const builds = (folder: string) => readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => join(folder, name));
const useLock = (path: string) => `${path}.db`;

/** A lock that nobody refers to would be collected, and opened by that. */
const held = new Set<() => void>();

/** Keeps a build from being removed until the end of this process, or until it is released. SQLite lets go of it even when the process is killed. */
export function holdBuild(path: string) {
  // Another run that asks whether the build is in use is in the way for a moment.
  for (let count = 0; count < 40; count += 1) {
    const close = tryLock(useLock(path), "e2e");
    if (close) {
      held.add(close);
      return () => {
        held.delete(close);
        close();
      };
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  throw new Error("This build is being removed");
}

/** Undefined when a file changed meanwhile, also when it is back to what it was. Then nobody knows what the build contains. */
async function makeBuild(plan: BuildPlan): Promise<string | undefined> {
  const { root, folder } = plan;
  const path = join(folder, randomUUID().slice(0, 8));
  const startedAt = Date.now();
  const key = keyOf(plan);
  try {
    const used = [...new Set(await plan.build(path))].map((file) => relative(root, file));
    const own = new Set(inputFiles(root));
    const packages = used.filter((file) => file.split(sep)[0] === "node_modules");
    const unknown = used.find((file) => !own.has(file) && !packages.includes(file));
    if (unknown !== undefined && keyOf(plan) === key) throw new Error(`${unknown} goes into the build, but tools/test-build.ts does not look at it. Add it to its inputs.`);
    const manifest: Manifest = { key, builtAt: new Date().toISOString(), packages: Object.fromEntries(packages.map((file) => [file, hash(readFileSync(join(root, file)))])) };
    if (keyOf(plan) !== key || [...own, ...packages].some((file) => statSync(join(root, file)).ctimeMs >= startedAt)) {
      rmSync(path, { recursive: true, force: true });
      return undefined;
    }
    // Only a finished build has this file.
    writeFileSync(join(path, "build.tmp"), JSON.stringify(manifest));
    renameSync(join(path, "build.tmp"), join(path, manifestName));
    return path;
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
}

/** Removes what no run uses, except for the last few. */
function removeOld(folder: string, current: string) {
  const lastUse = (path: string) => statSync(join(path, manifestName), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const others = builds(folder).filter((path) => path !== current).toSorted((a, b) => lastUse(b) - lastUse(a));
  const isKept = (path: string, index: number) => index < kept && readManifest(path) !== undefined;
  for (const path of others.filter((other, index) => !isKept(other, index))) {
    const release = tryLock(useLock(path), "unit");
    if (!release) continue;
    rmSync(path, { recursive: true, force: true });
    release();
    rmSync(useLock(path), { force: true });
  }
}

/** The build of the current source. When two runs need one at once, the second waits for the first and uses the same. */
export async function acquireBuild(plan = desktopPlan, log: (line: string) => void = console.log): Promise<UsedBuild> {
  const { root, folder } = plan;
  mkdirSync(folder, { recursive: true });
  const lock = join(folder, "building.db");
  let unlock = tryLock(lock, "unit");
  if (!unlock) log("[tests] Waiting for another run that prepares a build…");
  while (!unlock) {
    await wait(100);
    unlock = tryLock(lock, "unit");
  }
  try {
    const start = performance.now();
    const key = keyOf(plan);
    let path = builds(folder).find((candidate) => {
      const manifest = readManifest(candidate);
      return manifest?.key === key && hasPackages(root, manifest);
    });
    const isReused = path !== undefined;
    for (let attempt = 1; !path; attempt += 1) {
      path = await makeBuild(plan);
      if (path) log(`[tests] Built Octave in ${Math.round(performance.now() - start)} ms`);
      else if (attempt === attempts) throw new Error("Files of Octave kept changing while it was built. Try again once they are saved.");
      else log("[tests] A file changed while Octave was built. Building it again…");
    }
    if (isReused) {
      utimesSync(join(path, manifestName), new Date(), new Date());
      log(`[tests] Reused the build from ${readManifest(path)!.builtAt}, nothing in it has changed`);
    }
    const release = holdBuild(path);
    removeOld(folder, path);
    return { path, isReused, release };
  } finally {
    unlock();
  }
}
