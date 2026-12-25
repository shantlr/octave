import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDesktop } from "../../tools/build.ts";
import { currentBranch, desktopRoot, developmentProfile, electronPath, launchEnvironment, newId } from "../../tools/launch.ts";
import { writeMarkdownRecordings } from "./markdown.ts";

/** Opens Octave with the made-up Markdown replies of the conversation scenario, to look at by hand. Contacts no agent. */
const folder = mkdtempSync(join(tmpdir(), "octave-markdown-"));
const build = join(desktopRoot, "out", "demo", newId());
await buildDesktop(build);
const electron = spawn(electronPath({ hidden: process.argv.includes("--hidden") }), [join(build, "main.js")], {
  env: launchEnvironment({ profile: developmentProfile("markdown"), launchId: newId(), branch: currentBranch(), scenario: "long-history", hidden: process.argv.includes("--hidden"), agents: { mode: "replay", recordings: writeMarkdownRecordings(folder) }, stepDelay: 700 }),
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => electron.kill("SIGTERM"));
electron.once("exit", (code) => {
  for (const path of [folder, build]) rmSync(path, { recursive: true, force: true });
  process.exit(code ?? 1);
});
