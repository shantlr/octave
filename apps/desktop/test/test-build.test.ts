import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { acquireBuild, type BuildPlan } from "../../../tools/test-build.ts";

/** A small checkout with one file of each kind that goes into a build. */
const files = {
  "apps/desktop/src/main/main.ts": "main 1",
  "packages/core/src/runners/worker.py": "worker 1",
  "packages/agent-runner/runtime/package-lock.json": "runner 1",
  "patches/sample@1.0.0.patch": "patch 1",
  "docs/brand/octave-app-icon.png": "icon 1",
  "tools/build.ts": "build 1",
  "pnpm-lock.yaml": "lock 1",
  "node_modules/.pnpm/lock.yaml": "installed 1",
  "node_modules/.pnpm/sample@1.0.0/node_modules/sample/index.js": "sample 1",
};
type Name = keyof typeof files;
const main = "apps/desktop/src/main/main.ts";
const sample = "node_modules/.pnpm/sample@1.0.0/node_modules/sample/index.js";

let root: string;
let plan: BuildPlan;
let made: string[];
const write = (name: string, text: string) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
};
const acquire = (change: Partial<BuildPlan> = {}) => acquireBuild({ ...plan, ...change }, () => {});
const builds = () => readdirSync(plan.folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => join(plan.folder, name));

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "octave-test-build-")));
  for (const [name, text] of Object.entries(files)) write(name, text);
  made = [];
  plan = {
    root,
    folder: join(root, "apps/desktop/out/test-builds"),
    node: "v24.0.0",
    async build(outDir) {
      made.push(outDir);
      mkdirSync(outDir, { recursive: true });
      cpSync(join(root, main), join(outDir, "main.js"));
      return [main, "packages/core/src/runners/worker.py", "packages/agent-runner/runtime/package-lock.json", "patches/sample@1.0.0.patch", "docs/brand/octave-app-icon.png", sample].map((name) => join(root, name));
    },
  };
  // A build does not trust a file that changed while it ran, and the clock of files is a little coarse.
  await wait(20);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a second run starts without building", async () => {
  const first = await acquire();
  first.release();
  const second = await acquire();
  expect([first.isReused, second.isReused]).toEqual([false, true]);
  expect(second.path).toBe(first.path);
  expect(made).toHaveLength(1);
});

test("what Vite sets while it builds is no change", async () => {
  const build: BuildPlan["build"] = (outDir) => {
    vi.stubEnv("NODE_ENV", "production");
    return plan.build(outDir);
  };
  (await acquire({ build })).release();
  expect(made).toHaveLength(1);
  vi.unstubAllEnvs();
  expect((await acquire({ build })).isReused).toBe(true);
});

test.each<[string, Name]>([
  ["the source", main],
  ["a copied file", "packages/core/src/runners/worker.py"],
  ["the lock file for runners", "packages/agent-runner/runtime/package-lock.json"],
  ["a patch for runners", "patches/sample@1.0.0.patch"],
  ["the icon", "docs/brand/octave-app-icon.png"],
  ["the build script", "tools/build.ts"],
  ["the list of packages", "pnpm-lock.yaml"],
  ["what is installed", "node_modules/.pnpm/lock.yaml"],
  ["the content of a package", sample],
])("a change of %s needs a new build, and undoing it brings the old one back", async (_, name) => {
  const first = await acquire();
  const { mtime } = { mtime: new Date(2020, 1, 1) };
  write(name, "changed");
  // Its date says that nothing happened.
  utimesSync(join(root, name), mtime, mtime);
  await wait(20);
  const changed = await acquire();
  expect(changed.isReused).toBe(false);
  expect(changed.path).not.toBe(first.path);
  write(name, files[name]);
  const back = await acquire();
  expect(back).toMatchObject({ isReused: true, path: first.path });
});

test("a new file, a missing file and another version of Node need a new build", async () => {
  await acquire();
  write("apps/desktop/src/main/extra.ts", "extra");
  await wait(20);
  expect((await acquire()).isReused).toBe(false);
  rmSync(join(root, "apps/desktop/src/main/extra.ts"));
  expect((await acquire()).isReused).toBe(true);
  expect((await acquire({ node: "v24.0.1" })).isReused).toBe(false);
  rmSync(join(root, "docs/brand/octave-app-icon.png"));
  write("docs/brand/other.png", "nothing of the build");
  const build: BuildPlan["build"] = async (outDir) => (await plan.build(outDir)).filter((name) => !name.endsWith("icon.png"));
  expect((await acquire({ build })).isReused).toBe(false);
});

test("a file that nobody looks at cannot go into a build unnoticed", async () => {
  write("docs/words.txt", "words");
  await expect(acquire({ build: async (outDir) => [...(await plan.build(outDir)), join(root, "docs/words.txt")] })).rejects.toThrow("docs/words.txt goes into the build");
  expect(builds()).toEqual([]);
});

test("two runs at once share one build", async () => {
  const build: BuildPlan["build"] = async (outDir) => {
    await wait(150);
    return plan.build(outDir);
  };
  const [a, b] = await Promise.all([acquire({ build }), acquire({ build })]);
  expect(a.path).toBe(b.path);
  expect([a.isReused, b.isReused].toSorted()).toEqual([false, true]);
  expect(made).toHaveLength(1);
});

test("a build that failed is never used", async () => {
  const build: BuildPlan["build"] = async (outDir) => {
    await plan.build(outDir);
    throw new Error("A mistake in the source");
  };
  await expect(acquire({ build })).rejects.toThrow("A mistake in the source");
  expect(builds()).toEqual([]);
  expect((await acquire()).isReused).toBe(false);
});

test("a build whose process was killed is never used, and the next run does not wait for it", async () => {
  const module = new URL("../../../tools/test-build.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", `
    import { mkdirSync, writeFileSync } from "node:fs";
    import { acquireBuild } from ${JSON.stringify(module)};
    const [root, folder, node] = process.argv.slice(1);
    await acquireBuild({ root, folder, node, async build(outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(outDir + "/main.js", "half");
      process.send("building");
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      return [];
    } });
  `, root, plan.folder, plan.node], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("building");
    const next = acquire();
    child.kill("SIGKILL");
    await exited;
    const { path, isReused } = await next;
    expect(isReused).toBe(false);
    expect(readFileSync(join(path, "main.js"), "utf8")).toBe("main 1");
    expect(builds()).toEqual([path]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
});

test.each<[string, Name, string]>([
  ["changed", main, "main 2"],
  ["changed and was put back", main, "main 1"],
  ["changed in a package", sample, "sample 2"],
])("source that %s during a build is built again", async (_, name, text) => {
  const build: BuildPlan["build"] = async (outDir) => {
    const used = await plan.build(outDir);
    if (made.length === 1) {
      write(name, "for a moment");
      write(name, text);
      await wait(20);
    }
    return used;
  };
  const { path } = await acquire({ build });
  expect(made).toHaveLength(2);
  expect(path).toBe(made[1]);
  expect(existsSync(made[0]!)).toBe(false);
  expect(readFileSync(join(path, "main.js"), "utf8")).toBe(readFileSync(join(root, main), "utf8"));
});

test("source that never stops changing ends the run", async () => {
  const build: BuildPlan["build"] = async (outDir) => {
    const used = await plan.build(outDir);
    write(main, `main ${made.length + 1}`);
    return used;
  };
  await expect(acquire({ build })).rejects.toThrow("kept changing");
  expect(builds()).toEqual([]);
});

test("old builds go, but never one that a run still uses", async () => {
  const used = await acquire();
  const paths: string[] = [];
  for (let count = 2; count <= 6; count += 1) {
    write(main, `main ${count}`);
    await wait(20);
    const next = await acquire();
    next.release();
    paths.push(next.path);
  }
  expect(existsSync(join(used.path, "main.js"))).toBe(true);
  // The current one and the last two before it.
  expect(builds().toSorted()).toEqual([used.path, ...paths.slice(-3)].toSorted());
  used.release();
  write(main, "main 7");
  await wait(20);
  await acquire();
  expect(existsSync(used.path)).toBe(false);
  expect(readdirSync(plan.folder).filter((name) => name.startsWith(used.path.slice(-8)))).toEqual([]);
});
