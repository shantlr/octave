import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Store } from "../packages/core/src/store.ts";
import { testRunVariable, type TestRun } from "../tests/support/test-run.ts";
import { acquireBuild } from "./test-build.ts";
import { acquireTestLock, electronWorkers } from "./test-lock.ts";
import { reportSleep } from "./test-sleep.ts";
import { useDeveloperGit } from "./developer-git.ts";
import { electronPath, fail, newId, repositoryRoot } from "./launch.ts";
import { holding, startPrivateRun } from "./private-run.ts";
import { holdTransforms, pruneTransforms, transformFolder } from "./transform-cache.ts";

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

let code = 1;
try {
  await holding(async (hold) => {
    hold(await acquireTestLock("e2e"));
    const admittedAt = Date.now();
    const own = await startPrivateRun();
    hold(own.finish);
    // What this process starts belongs to the run as well.
    Object.assign(process.env, own.env);
    hold(useDeveloperGit() ?? (() => {}));
    const id = newId();
    const run: Omit<TestRun, "build" | "electron"> = {
      id,
      startedAt,
      workers,
      root: own.root,
      database: join(own.root, "prepared.db"),
      reports: join(repositoryRoot, "test-reports", id),
      // A hidden window draws almost no frames on Linux. Its tests have a virtual display, which nobody sees.
      headed: values.headed || process.platform === "linux",
    };
    const releaseTransforms = holdTransforms();
    hold(() => {
      releaseTransforms();
      pruneTransforms();
    });
    // Electron unpacks itself on first use. Doing that here keeps parallel workers from unpacking over each other.
    const electron = electronPath({ hidden: !run.headed });
    const build = await acquireBuild();
    hold(build.release);
    hold(() => reportSleep(admittedAt));
    const all: TestRun = { ...run, build: build.path, electron };
    new Store(run.database).close();
    const cli = join(createRequire(import.meta.url).resolve("@playwright/test/package.json"), "..", "cli.js");
    const args = [cli, "test", `--repeat-each=${values.repeat}`, ...scenarios.map((name) => `/${name}[.]spec[.]ts$`), ...(values.grep ? ["--grep", values.grep] : [])];
    code = await own.run(args, { [testRunVariable]: JSON.stringify(all), PLAYWRIGHT_TRANSFORM_CACHE_DIR: transformFolder }, repositoryRoot);
  });
} catch (error) {
  console.error(error);
  code ||= 1;
}
process.exit(code);
