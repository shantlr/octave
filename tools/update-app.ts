import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { currentBranch, repositoryRoot } from "./launch.ts";
import { cleanupProfiles } from "./profile-cleanup.ts";

const target = "/Applications/Octave.app";
const source = join(repositoryRoot, "out/Octave.app");
const log = join(homedir(), "Library/Application Support/Octave/personal/logs/main.jsonl");
const text = (tool: string, ...args: string[]) => execFileSync(tool, args, { encoding: "utf8" }).trim();
const run = (tool: string, ...args: string[]) => execFileSync(tool, args, { stdio: "inherit" });

function verify(path: string) {
  if (!lstatSync(path).isDirectory() ||
    text("plutil", "-extract", "CFBundleIdentifier", "raw", join(path, "Contents/Info.plist")) !== "local.octave.desktop") {
    throw new Error("Unrecognized app at " + path);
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

if (process.platform !== "darwin" || currentBranch() !== "main") throw new Error("Run pnpm update:app on the Mac from your main checkout.");
if (text("git", "status", "--porcelain", "--untracked-files=no")) throw new Error("Main has local changes. Commit or set them aside before packaging.");
const revision = text("git", "rev-parse", "HEAD");
if (existsSync(target)) verify(target);
run("pnpm", "package:mac");
verify(source);
if (revision !== text("git", "rev-parse", "HEAD")) throw new Error("Main changed while building. Run the update again.");

const stage = mkdtempSync("/Applications/.octave-update-");
const incoming = join(stage, "Octave.app");
const previous = join(stage, "Previous.app");
try {
  run("cp", "-Rc", source, incoming);
  verify(incoming);
  if (running(true)) {
    console.log("Waiting for Octave to quit. Check Octave if agents are active.");
    if (!await until(() => !running(), 60)) throw new Error("Octave stayed open. The installed app is unchanged.");
  }
  if (existsSync(target)) {
    verify(target);
    renameSync(target, previous);
  }
  const started = Date.now();
  try {
    renameSync(incoming, target);
    run("open", target);
  } catch (error) {
    if (!existsSync(incoming) && existsSync(target)) renameSync(target, incoming);
    if (existsSync(previous)) renameSync(previous, target);
    throw error;
  }
  const ready = await until(() => existsSync(log) && readFileSync(log, "utf8").split("\n").some((line) => {
    try {
      const event = JSON.parse(line);
      return event.name === "window.ready" && Date.parse(event.at) >= started;
    } catch { return false; }
  }), 30);
  if (!ready) throw new Error("Could not confirm startup. Inspect " + log);
  rmSync(previous, { recursive: true, force: true });
  console.log("Octave opened at build", revision.slice(0, 10));
  cleanupProfiles();
} finally {
  if (existsSync(previous)) console.warn("Previous application retained at", previous);
  else rmSync(stage, { recursive: true, force: true });
}
