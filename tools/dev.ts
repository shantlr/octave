import { cleanupProfiles, hasRunnerJournals, markCheckout, releaseDevBuild } from "./profile-cleanup.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createServer } from "vite";
import { readProfileMarker } from "../apps/desktop/src/main/profile.ts";
import { rendererConfig, watchProcesses } from "./build.ts";
import { currentBranch, desktopRoot, developmentProfile, electronPath, fail, launchEnvironment, newId, parseAgents, parseScenario } from "./launch.ts";

// An inherited "production" would silently turn hot reload off.
process.env["NODE_ENV"] = "development";

const { values } = parseArgs({
  options: { scenario: { type: "string", default: "busy-workspace" }, profile: { type: "string" }, agents: { type: "string", default: "samples" }, reset: { type: "boolean", default: false }, hidden: { type: "boolean", default: false } },
});
const scenario = parseScenario(values.scenario);
const profile = developmentProfile(values.profile);
const launchId = newId();
const agents = parseAgents(values.agents);

if (values.reset) resetProfile();
markCheckout(profile);
cleanupProfiles();

// Each launch has its own output and cache, so two of them in one checkout cannot disturb each other.
const outDir = join(desktopRoot, "out", "dev", `${profile.id}-${launchId}`);
const server = await createServer({
  ...rendererConfig(),
  cacheDir: join(outDir, "vite-cache"),
  server: { ...rendererConfig().server, host: "127.0.0.1", port: 0 },
});

let electron: ChildProcess | undefined;
let isRestarting = false;
let isStopping = false;
let stopRequested = false;

const closeWatchers = await watchProcesses(outDir, restart);
await server.listen();
const address = server.httpServer!.address();
if (address === null || typeof address === "string") fail("The development server has no port");
const rendererUrl = `http://127.0.0.1:${address.port}/`;

console.log(`Octave · profile ${profile.id} · scenario ${scenario} · renderer ${rendererUrl}`);
launch();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    stopRequested = true;
    electron?.kill("SIGTERM");
  });
}

function launch({ keepFocus = false } = {}) {
  electron = spawn(electronPath({ hidden: values.hidden }), [join(outDir, "main.js")], {
    env: launchEnvironment({ profile, launchId, branch: currentBranch(), scenario, hidden: values.hidden, keepFocus, ...agents, stepDelay: 700, rendererUrl }, "persistent"),
    stdio: "inherit",
  });
  electron.once("exit", (code) => {
    if (isRestarting && !stopRequested) {
      isRestarting = false;
      launch({ keepFocus: true });
    } else void stop(code ?? 1);
  });
}

function restart() {
  if (isRestarting || stopRequested || isStopping || !electron) return;
  console.log("The main or core process changed. Restarting Octave.");
  isRestarting = true;
  electron.kill("SIGTERM");
}

async function stop(code: number) {
  if (isStopping) return;
  isStopping = true;
  await Promise.all([server.close(), closeWatchers()]);
  // A supervisor in backoff still needs runner.js and its imports.
  releaseDevBuild(profile, outDir);
  process.exit(code);
}

function resetProfile() {
  if (!existsSync(profile.root)) return;
  const marker = readProfileMarker(profile.root);
  if (marker?.id !== profile.id || marker.kind !== "development") fail("This folder is not the development profile of this worktree. Nothing was deleted.");
  if (isOpen()) fail("Octave is open for this profile. Quit it first.");
  if (hasRunnerJournals(profile.root)) fail("Reopen this profile and finish or stop its agents before resetting it.");
  rmSync(profile.root, { recursive: true });
  console.log(`Deleted the data of profile ${profile.id}.`);
}

/** Chromium's lock is a link that ends in the process ID of its owner. */
function isOpen() {
  try {
    process.kill(Number(readlinkSync(join(profile.root, "user-data", "SingletonLock")).split("-").at(-1)), 0);
    return true;
  } catch {
    return false;
  }
}
