import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildDesktop } from "../../tools/build.ts";
import { currentBranch, desktopRoot, electronPath, launchEnvironment, newId } from "../../tools/launch.ts";
import { createShop, implementAlone } from "./implementers.ts";
import { StandInAgents } from "./stand-ins.ts";

/**
 * Opens Octave with a small shop to implement something in, and agents that work in their checkouts by themselves. Contacts
 * nobody. With a folder, everything stays there for the next start. Without one, nothing stays behind.
 */
const kept = process.argv.slice(2).find((argument) => !argument.startsWith("--"));
const folder = kept ? resolve(kept) : mkdtempSync(join(tmpdir(), "octave-implementation-"));
mkdirSync(folder, { recursive: true });
const root = realpathSync(folder);
const shop = join(root, "shop");
if (!existsSync(shop)) createShop(shop);
const build = join(desktopRoot, "out", "demo", newId());
const agents = await new StandInAgents().open();
agents.onAgent = (agent) => implementAlone(agent);
await buildDesktop(build);
const hidden = process.argv.includes("--hidden");
const profile = { id: "implementation", root: join(root, "implementation"), kind: "test" } as const;
console.log(`\nThe repository to choose: ${shop}\n`);
const electron = spawn(electronPath({ hidden }), [join(build, "main.js")], { env: launchEnvironment({ profile, launchId: newId(), branch: currentBranch(), scenario: "busy-workspace", hidden, agents: agents.access }), stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => electron.kill("SIGTERM"));
electron.once("exit", (code) => {
  void agents.close().finally(() => {
    for (const path of [build, ...(kept ? [] : [root])]) rmSync(path, { recursive: true, force: true });
    process.exit(code ?? 1);
  });
});
