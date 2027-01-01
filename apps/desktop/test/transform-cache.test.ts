import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test } from "vitest";
import { repositoryRoot } from "../../../tools/launch.ts";
import { holdTransforms, pruneTransforms, transformBudget, transformFolder } from "../../../tools/transform-cache.ts";

let folder: string;
let cache: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-transforms-")));
  cache = join(folder, "cache");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const files = () => (existsSync(cache) ? readdirSync(cache, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).toSorted() : []);

/** An entry as Playwright writes it, 8 KB for the code and 4 KB for the map. */
function add(name: string, age: number) {
  const place = join(cache, name.slice(0, 2));
  mkdirSync(place, { recursive: true });
  for (const [end, size] of [["js", 8192], ["map", 4096]] as const) {
    const path = join(place, `${name}.${end}`);
    writeFileSync(path, "x".repeat(size));
    utimesSync(path, age, age);
  }
}
const names = () => [...new Set(files().map((path) => path.split("/").at(-1)!.split(".")[0]))];

test("the oldest entries go in pairs once the cache is larger than its budget, and only then", () => {
  for (const [index, name] of ["d4", "a1", "c3", "b2"].entries()) add(name, 1000 + index);
  const size = pruneTransforms(cache).bytes!;
  expect(pruneTransforms(cache, size)).toEqual({ state: "small", bytes: size });
  expect(files()).toHaveLength(8);
  expect(pruneTransforms(cache, size - 1)).toEqual({ state: "pruned", bytes: size / 2 });
  expect(names()).toEqual(["b2", "c3"]);
});

test("while a run uses the cache nothing goes, and the last run to end looks again", () => {
  for (const name of ["a1", "b2"]) add(name, 1000);
  const [first, second] = [holdTransforms(cache), holdTransforms(cache)];
  expect(pruneTransforms(cache, 1)).toEqual({ state: "busy" });
  first();
  expect(pruneTransforms(cache, 1)).toEqual({ state: "busy" });
  expect(files()).toHaveLength(4);
  second();
  expect(pruneTransforms(cache, 1)).toEqual({ state: "pruned", bytes: 0 });
  expect(files()).toEqual([]);
  // The next run can take it again at once.
  holdTransforms(cache)();
});

test("Playwright uses the cache again, and makes what was removed once more", async () => {
  const project = join(folder, "project");
  mkdirSync(join(project, "node_modules", "@playwright"), { recursive: true });
  const installed = join(createRequire(join(repositoryRoot, "package.json")).resolve("@playwright/test/package.json"), "..");
  symlinkSync(installed, join(project, "node_modules", "@playwright", "test"), "junction");
  writeFileSync(join(project, "playwright.config.ts"), `export default { testDir: "." } satisfies object;\n`);
  writeFileSync(join(project, "sample.spec.ts"), `import { test } from "@playwright/test";\ntest("sample" as string, () => {});\n`);
  const list = async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [join(installed, "cli.js"), "test", "--list"], { cwd: project, env: { ...process.env, PLAYWRIGHT_TRANSFORM_CACHE_DIR: cache, TMPDIR: folder } });
    expect(stdout).toContain("Total: 1 test in 1 file");
  };
  const written = () => files().map((path) => [path, statSync(path).mtimeMs]);

  await list();
  const first = written();
  expect(first.length).toBeGreaterThanOrEqual(2);
  await list();
  expect(written()).toEqual(first);
  expect(pruneTransforms(cache, 0).state).toBe("pruned");
  expect(files()).toEqual([]);
  await list();
  expect(files()).toEqual(first.map(([path]) => path));
  // Half an entry is no reason to fail either.
  const code = files().find((path) => path.endsWith(".js"))!;
  writeFileSync(code, readFileSync(code, "utf8").slice(0, 60));
  await list();
  expect(readdirSync(folder).filter((name) => name.startsWith("playwright-transform-cache"))).toEqual([]);
});

test("the cache of this checkout has a limit and is in no temporary folder", () => {
  expect(transformBudget).toBe(128 * 1024 * 1024);
  expect(transformFolder.startsWith(join(repositoryRoot, "apps"))).toBe(true);
});
