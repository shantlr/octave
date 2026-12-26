import { cleanupProfiles, markCheckout } from "./profile-cleanup.ts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { currentBranch, desktopRoot, developmentProfile, electronPath, fail, launchEnvironment, newId, parseAgents, parseMemory, parseScenario } from "./launch.ts";

const { values } = parseArgs({ options: { scenario: { type: "string", default: "busy-workspace" }, profile: { type: "string" }, agents: { type: "string", default: "samples" }, memory: { type: "string", default: "off" }, "memory-tokens": { type: "string" }, hidden: { type: "boolean", default: false } } });
const main = join(desktopRoot, "out", "build", "main.js");
if (!existsSync(main)) fail("There is no build yet. Run pnpm build first.");

const profile = developmentProfile(values.profile);
markCheckout(profile);
cleanupProfiles();
const electron = spawn(electronPath({ hidden: values.hidden }), [main], {
  env: launchEnvironment({ profile, launchId: newId(), branch: currentBranch(), scenario: parseScenario(values.scenario), hidden: values.hidden, ...parseAgents(values.agents), ...parseMemory(values.memory, values["memory-tokens"]), stepDelay: 700 }),
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => electron.kill("SIGTERM"));
electron.once("exit", (code) => process.exit(code ?? 1));
