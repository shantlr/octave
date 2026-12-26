import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDesktop } from "../../tools/build.ts";
import { currentBranch, desktopRoot, electronPath, launchEnvironment, newId, repositoryRoot } from "../../tools/launch.ts";
import { playAlone } from "./self-playing.ts";
import { StandInAgents } from "./stand-ins.ts";

/** Opens Octave with sample knowledge and agents that play by themselves. Contacts no agent, and leaves nothing behind. */
const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-memory-")));
const build = join(desktopRoot, "out", "demo", newId());
const agents = await new StandInAgents().open();
agents.onAgent = (agent) => playAlone(agent, 700);
await buildDesktop(build);
const hidden = process.argv.includes("--hidden");
const profile = { id: "knowledge", root: join(folder, "knowledge"), kind: "test" } as const;
const launch = { profile, launchId: newId(), branch: currentBranch(), scenario: "busy-workspace", hidden, agents: agents.access, memoryStandIn: join(repositoryRoot, "tests/support/memory-stand-in.ts") } as const;
const electron = spawn(electronPath({ hidden }), [join(build, "main.js")], { env: launchEnvironment(launch), stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => electron.kill("SIGTERM"));
electron.once("exit", (code) => {
  void agents.close().finally(() => {
    for (const path of [folder, build]) rmSync(path, { recursive: true, force: true });
    process.exit(code ?? 1);
  });
});
