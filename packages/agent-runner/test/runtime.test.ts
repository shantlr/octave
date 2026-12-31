import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { installedAdapter } from "../../agent-acp/src/adapter.ts";
import { readRuntime, runnerNode } from "../src/runtime.ts";

const root = join(import.meta.dirname, "../../..");
const lock = JSON.parse(readFileSync(join(import.meta.dirname, "../runtime/package-lock.json"), "utf8")) as { packages: Record<string, { version?: string; integrity?: string; libc?: string[]; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; optional?: boolean }> };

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
  for (const name of [...adapters, "@openai/codex", "@anthropic-ai/claude-agent-sdk"]) {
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

/** `worker.py` turns these into required packages, so that npm cannot leave one out and still report success. */
test("both agents have a build for each system of a runner", async () => {
  for (const name of ["@openai/codex", "@anthropic-ai/claude-agent-sdk"]) for (const arch of ["x64", "arm64"]) {
    const build = `${name}-linux-${arch}`;
    expect(lock.packages[`node_modules/${name}`]!.optionalDependencies![build]).toBeTruthy();
    expect(lock.packages[`node_modules/${build}`]!.optional).toBe(true);
  }
  const { manifest } = await runtime();
  expect(manifest.space!.adapters).toBeGreaterThan(manifest.space!.node);
});

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-runtime-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const lockFile = join(import.meta.dirname, "../runtime/package-lock.json");
const runtime = (patches = join(root, "patches")) => readRuntime(lockFile, lockFile, patches);
/** Where pnpm put a package on this Mac, with its patch. */
const installed = (name: string) => {
  let place = dirname(installedAdapter(name, join(root, "packages/agent-acp/package.json")).args[0]!);
  while (!existsSync(join(place, "package.json"))) place = dirname(place);
  return place;
};
const git = (cwd: string, input: string, ...args: string[]) => execFileSync("git", args, { cwd, input, env: { PATH: process.env["PATH"]!, GIT_CEILING_DIRECTORIES: dirname(cwd) } });

/** Runs that part of the real worker. */
function patch(patches: string) {
  const worker = join(root, "packages/core/src/runners/worker.py");
  const script = `import pathlib, sys
source = open(sys.argv[1]).read()
__file__ = sys.argv[2] + "/worker.py"
exec(source[:source.index("\\narguments = ")])
try:
    patch_adapters(pathlib.Path(sys.argv[2]), sys.stdin.read())
except RuntimeProblem as error:
    sys.exit(error.problem + ": " + error.detail)`;
  return spawnSync("python3", ["-c", script, worker, folder], { input: patches, encoding: "utf8" });
}

/** The packages with a patch, as npm installs them. */
async function original() {
  const patches = JSON.parse((await runtime()).files.patches) as Record<string, string>;
  return Object.entries(patches).map(([key, diff]) => {
    const name = key.slice(0, key.lastIndexOf("@"));
    const place = join(folder, "node_modules", name);
    const files = [...diff.matchAll(/^\+\+\+ b\/(.*)$/gm)].map((match) => match[1]!);
    for (const file of ["package.json", ...files]) {
      mkdirSync(dirname(join(place, file)), { recursive: true });
      cpSync(join(installed(name), file), join(place, file));
    }
    git(place, diff, "apply", "--reverse", "-");
    return { key, name, place, diff, files };
  });
}

test("a runner gets every patch of an adapter, for the version that it installs", async () => {
  const patched = [...readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").matchAll(/^ {2}'?(@?[^@\n]+)@([^'\n]+)'?: patches\/.*$/gm)].map(([, name, version]) => ({ name: name!, version: version! })).filter(({ name }) => lock.packages[`node_modules/${name}`]);
  expect(patched.length).toBeGreaterThan(0);
  expect(Object.keys(JSON.parse((await runtime()).files.patches))).toEqual(patched.map(({ name, version }) => `${name}@${version}`));
  for (const { name, version } of patched) expect(lock.packages[`node_modules/${name}`]!.version).toBe(version);
});

test("a runner makes the same adapters from the originals as pnpm on this Mac", async () => {
  // Somebody can keep their home folder in Git.
  execFileSync("git", ["init", "-q", folder]);
  const packages = await original();
  for (const { name, place, files } of packages) for (const file of files) expect(readFileSync(join(place, file), "utf8")).not.toBe(readFileSync(join(installed(name), file), "utf8"));
  expect(patch((await runtime()).files.patches)).toMatchObject({ status: 0 });
  for (const { name, place, files } of packages) for (const file of files) expect(readFileSync(join(place, file), "utf8")).toBe(readFileSync(join(installed(name), file), "utf8"));
});

test("a patch that does not fit exactly is refused", async () => {
  const { patches } = (await runtime()).files;
  const [{ key, name, place, diff, files }] = (await original()) as [Awaited<ReturnType<typeof original>>[number]];
  const file = join(place, files[0]!);
  const before = readFileSync(file, "utf8");
  // The place of the change still looks the same, but another part of the file differs.
  writeFileSync(file, `${before}\n`);
  expect(patch(patches).stderr).toContain(`unsupported: The patch does not fit ${name}`);
  writeFileSync(file, before.replaceAll("setTimeout", "later"));
  expect(patch(patches).stderr).toContain(`unsupported: The patch does not fit ${name}`);
  writeFileSync(file, before);
  expect(patch(JSON.stringify({ [key]: diff.replace(/^index .*$/m, "index 1234567..89abcde") })).stderr).toContain("does not name the result");
  expect(patch(JSON.stringify({ [`${name}@0.0.1`]: diff })).stderr).toContain("another version");
  expect(patch(patches).status).toBe(0);
});

test("other patches make other adapters, and everything else keeps their name", async () => {
  const { manifest, files } = await runtime();
  expect(manifest.adapters).not.toBe(createHash("sha256").update(files.lock).digest("hex"));
  cpSync(join(root, "patches"), folder, { recursive: true });
  writeFileSync(join(folder, "not-on-a-runner@1.0.0.patch"), "a patch of something else");
  expect((await runtime(folder)).manifest).toEqual(manifest);
  const [name] = Object.keys(JSON.parse(files.patches) as object);
  writeFileSync(join(folder, `${name!.replace("/", "__")}.patch`), "changed");
  expect((await runtime(folder)).manifest.adapters).not.toBe(manifest.adapters);
});
