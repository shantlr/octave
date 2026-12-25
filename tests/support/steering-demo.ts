import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDesktop } from "../../tools/build.ts";
import { currentBranch, desktopRoot, electronPath, launchEnvironment, newId } from "../../tools/launch.ts";
import { playAlone } from "./self-playing.ts";
import { StandInAgents } from "./stand-ins.ts";

/** Opens Octave with the real adapters above agents that play by themselves, to write to them by hand. Contacts no agent, and leaves nothing behind. */
const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-steering-")));
const build = join(desktopRoot, "out", "demo", newId());
const agents = await new StandInAgents().open();
agents.onAgent = (agent) => playAlone(agent);
await buildDesktop(build);
const hidden = process.argv.includes("--hidden");
const profile = { id: "steering", root: join(folder, "steering"), kind: "test" } as const;
const electron = spawn(electronPath({ hidden }), [join(build, "main.js")], { env: launchEnvironment({ profile, launchId: newId(), branch: currentBranch(), scenario: "busy-workspace", hidden, agents: agents.access }), stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => electron.kill("SIGTERM"));
electron.once("exit", (code) => {
  void agents.close().finally(() => {
    for (const path of [folder, build]) rmSync(path, { recursive: true, force: true });
    process.exit(code ?? 1);
  });
});
