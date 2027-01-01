import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporaryFolder } from "../../../tests/support/lifetime.ts";
import { holding, startPrivateRun } from "../../../tools/private-run.ts";
import { trackedFolder } from "../../../tools/run-folders.ts";

/** A launcher and its program for `private-run.test.ts`, which ends either of them at any moment. */
const [role, records, outside] = process.argv.slice(2) as [string, string, string];
const say = (message: object) => console.log(JSON.stringify(message));

if (role === "program") {
  const folder = await temporaryFolder();
  // Playwright leaves such an empty folder for each Electron, and a fixture has whole worktrees.
  mkdirSync(join(process.env["TMPDIR"]!, "playwright-artifacts-sample"));
  writeFileSync(join(folder.root, "large.txt"), "sample".repeat(1000));
  const tracked = trackedFolder(outside, "tracked-");
  writeFileSync(join(tracked, "file.txt"), "sample");
  for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => {});
  say({ program: process.pid, tracked, fixture: folder.root });
  // It would go on writing for as long as it runs.
  setInterval(() => writeFileSync(join(folder.root, "log.txt"), String(Date.now())), 50);
  setTimeout(() => process.exit(2), 60_000);
} else {
  const code = await holding(async (hold) => {
    const run = await startPrivateRun({ records, looks: [0, 500, 500, 1000] });
    hold(run.finish);
    Object.assign(process.env, run.env);
    say({ launcher: process.pid, helper: run.helper, root: run.root, short: run.env["MAC_CHROMIUM_TMPDIR"] });
    return run.run([import.meta.filename, "program", records, outside]);
  });
  process.exit(code);
}
