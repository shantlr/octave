import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Store } from "../packages/core/src/store.ts";
import { testRunVariable, type TestRun } from "../tests/support/test-run.ts";
import { acquireBuild, type UsedBuild } from "./test-build.ts";
import { acquireTestLock, electronWorkers } from "./test-lock.ts";
import { reportSleep } from "./test-sleep.ts";
import { useDeveloperGit } from "./developer-git.ts";
import { electronPath, fail, newId, repositoryRoot } from "./launch.ts";

const startedAt = Date.now();
const { values } = parseArgs({
  options: { scenario: { type: "string", multiple: true }, grep: { type: "string" }, repeat: { type: "string", default: "1" }, headed: { type: "boolean", default: false }, workers: { type: "string" } },
});
const workers = electronWorkers(values.workers);
const folder = join(repositoryRoot, "tests", "scenarios");
const scenarios = [...new Set(values.scenario)];
const available = readdirSync(folder).filter((file) => file.endsWith(".spec.ts")).map((file) => file.slice(0, -8));
for (const name of scenarios) {
  if (!available.includes(name)) fail(`Unknown scenario: ${name}. Choose one of ${available.join(", ")}.`);
}

const release = await acquireTestLock("e2e");
const admittedAt = Date.now();
const restoreGit = useDeveloperGit();
const id = newId();
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-test-")));
const run: Omit<TestRun, "build" | "electron"> = {
  id,
  startedAt,
  workers,
  root,
  database: join(root, "prepared.db"),
  reports: join(repositoryRoot, "test-reports", id),
  headed: values.headed,
};

let code = 1;
let build: UsedBuild | undefined;
try {
  // Electron unpacks itself on first use. Doing that here keeps parallel workers from unpacking over each other.
  const electron = electronPath({ hidden: !run.headed });
  build = await acquireBuild();
  const all: TestRun = { ...run, build: build.path, electron };
  new Store(run.database).close();
  const cli = join(createRequire(import.meta.url).resolve("@playwright/test/package.json"), "..", "cli.js");
  const args = [cli, "test", `--repeat-each=${values.repeat}`, ...scenarios.map((name) => `/${name}[.]spec[.]ts$`), ...(values.grep ? ["--grep", values.grep] : [])];
  const child = spawn(process.execPath, args, { cwd: repositoryRoot, env: { ...process.env, [testRunVariable]: JSON.stringify(all) }, stdio: "inherit" });
  // Ctrl+C reaches Playwright directly. Waiting for it here lets its cleanup finish first.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => signal === "SIGTERM" && child.kill(signal));
  code = await new Promise((resolve) => child.once("exit", (status) => resolve(status ?? 1)));
} finally {
  release();
  restoreGit?.();
  rmSync(run.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  build?.release();
  reportSleep(admittedAt);
}
process.exit(code);
