import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { UpdatePhase } from "../packages/contracts/src/index.ts";
import { describeFailure, installedApp as target, isUpdating, readUpdate, removeUpdate, updateFileVariable, writeUpdate } from "../apps/desktop/src/main/update-record.ts";
import { cleanEnvironment } from "../apps/desktop/src/main/terminal/environment.ts";
import { markVariable } from "../apps/desktop/src/main/terminal/process-tree.ts";
import { currentBranch, repositoryRoot } from "./launch.ts";
import { cleanupProfiles } from "./profile-cleanup.ts";

const source = join(repositoryRoot, "out/Octave.app");
const personal = join(homedir(), "Library/Application Support/Octave/personal");
const log = join(personal, "logs/main.jsonl");
const text = (tool: string, ...args: string[]) => execFileSync(tool, args, { encoding: "utf8" }).trim();
const run = (tool: string, ...args: string[]) => execFileSync(tool, args, { stdio: "inherit" });

/** Its message is written for the person. Anything else is a program that failed, and the log has the details. */
class UpdateError extends Error {}

function verify(path: string) {
  if (!lstatSync(path).isDirectory() ||
    text("plutil", "-extract", "CFBundleIdentifier", "raw", join(path, "Contents/Info.plist")) !== "local.octave.desktop") {
    throw new UpdateError("Unrecognized app at " + path);
  }
  run("codesign", "--verify", path);
}

// NSRunningApplication requests a normal Quit, including Octave's active-agent dialog.
// Match the actual bundle path so a test build with the same identifier stays open.
function running(quit = false) {
  return text("/usr/bin/osascript", "-l", "JavaScript", "-e", `
    ObjC.import('AppKit')
    function run() {
      const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('local.octave.desktop')
      for (let i = 0; i < apps.count; i++) {
        const app = apps.objectAtIndex(i)
        if (ObjC.unwrap(app.bundleURL.path) !== '${target}') continue
        if (${quit}) app.terminate
        return 'running'
      }
      return 'closed'
    }`) === "running";
}

async function until(check: () => boolean, seconds: number) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (check()) return true;
    await wait(500);
  }
  return false;
}

/** Puts the new app in place and opens it. When either fails, the previous app is back in its place. */
export function replaceApp({ incoming, installed, previous }: { incoming: string; installed: string; previous: string }, open: () => void) {
  if (existsSync(installed)) renameSync(installed, previous);
  try {
    renameSync(incoming, installed);
    open();
  } catch (error) {
    if (!existsSync(incoming) && existsSync(installed)) renameSync(installed, incoming);
    if (existsSync(previous)) renameSync(previous, installed);
    throw error;
  }
}

/** `open` hands on the environment. From a shell inside Octave, ELECTRON_RUN_AS_NODE would keep the new app from starting. */
function openApp() {
  execFileSync("open", [target], { stdio: "inherit", env: cleanEnvironment() });
}

async function update(report: (phase: UpdatePhase) => void, isFromApp: boolean, onFailure: (error: unknown) => void) {
  if (process.platform !== "darwin" || currentBranch() !== "main") throw new UpdateError("Run pnpm update:app on the Mac from your main checkout.");
  if (text("git", "status", "--porcelain", "--untracked-files=no")) throw new UpdateError("Main has local changes. Commit or set them aside before packaging.");
  report("building");
  const revision = text("git", "rev-parse", "HEAD");
  if (existsSync(target)) verify(target);
  run("pnpm", "package:mac");
  report("verifying");
  verify(source);
  if (revision !== text("git", "rev-parse", "HEAD")) throw new UpdateError("Main changed while building. Run the update again.");

  const stage = mkdtempSync("/Applications/.octave-update-");
  const incoming = join(stage, "Octave.app");
  const previous = join(stage, "Previous.app");
  try {
    run("cp", "-Rc", source, incoming);
    verify(incoming);
    report("restarting");
    const wasOpen = running(true);
    if (wasOpen) {
      console.log("Waiting for Octave to quit. Check Octave if agents are active.");
      if (!await until(() => !running(), 60)) throw new UpdateError("Octave stayed open. The installed app is unchanged.");
    }
    if (existsSync(target)) verify(target);
    // Someone who quit Octave during the build has the new app next time, and does not want it to appear now.
    const opens = wasOpen || !isFromApp;
    const started = Date.now();
    try {
      replaceApp({ incoming, installed: target, previous }, () => { if (opens) openApp(); });
    } catch (error) {
      // The app that comes back reads why.
      onFailure(error);
      if (wasOpen && existsSync(target)) openApp();
      throw error;
    }
    if (opens) {
      const ready = await until(() => existsSync(log) && readFileSync(log, "utf8").split("\n").some((line) => {
        try {
          const event = JSON.parse(line);
          return event.name === "window.ready" && Date.parse(event.at) >= started;
        } catch { return false; }
      }), 30);
      if (!ready) throw new UpdateError("Could not confirm startup. Inspect " + log);
    }
    rmSync(previous, { recursive: true, force: true });
    console.log(opens ? "Octave opened at build" : "Installed build", revision.slice(0, 10));
  } finally {
    if (existsSync(previous)) console.warn("Previous application retained at", previous);
    else rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const given = process.env[updateFileVariable];
  delete process.env[updateFileVariable];
  // Octave quits for the update, and ends everything in its terminals before the new app is in place.
  if (process.env[markVariable]) throw new Error("This terminal is part of Octave and ends with it. Use Rebuild & Restart in Octave, or run pnpm update:app in another terminal.");
  const file = given ?? join(personal, "data/update.json");
  if (given === undefined && isUpdating(readUpdate(file))) throw new Error("Octave is already being updated.");
  const revision = text("git", "rev-parse", "HEAD");
  let phase: UpdatePhase = "preparing";
  let hasReported = false;
  const onFailure = (error: unknown) => {
    if (hasReported) return;
    hasReported = true;
    // A terminal shows the failure itself.
    if (given === undefined) removeUpdate(file);
    else writeUpdate(file, { phase: "failed", message: error instanceof UpdateError ? error.message : describeFailure(phase) });
  };
  try {
    await update((next) => {
      phase = next;
      writeUpdate(file, { phase, pid: process.pid, revision });
    }, given !== undefined, onFailure);
    removeUpdate(file);
  } catch (error) {
    onFailure(error);
    throw error;
  }
  cleanupProfiles();
}
