import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDesktop } from "../../tools/build.ts";
import { currentBranch, desktopRoot, electronPath, launchEnvironment, newId, parseAgents } from "../../tools/launch.ts";
import { writeUsageProfile } from "./usage.ts";

/** Opens Octave with made-up replies for every kind of usage report, to look at by hand. Contacts no agent, and leaves nothing behind. */
const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-usage-")));
const build = join(desktopRoot, "out", "demo", newId());
const profile = { id: "usage", root: join(folder, "usage"), kind: "development" } as const;
writeUsageProfile(profile);
await buildDesktop(build);
const hidden = process.argv.includes("--hidden");
const electron = spawn(electronPath({ hidden }), [join(build, "main.js")], { env: launchEnvironment({ profile, launchId: newId(), branch: currentBranch(), scenario: "busy-workspace", hidden, ...parseAgents("replay"), stepDelay: 700 }), stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => electron.kill("SIGTERM"));
electron.once("exit", (code) => {
  for (const path of [folder, build]) rmSync(path, { recursive: true, force: true });
  process.exit(code ?? 1);
});
