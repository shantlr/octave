import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Launch } from "../apps/desktop/src/main/launch.ts";
import { prepareProfile, readProfileMarker } from "../apps/desktop/src/main/profile.ts";
import { developmentProfileId, developmentProfilesFolder, repositoryRoot } from "./launch.ts";

// Shared development roots may contain profiles created by a separate Git clone.
export function markCheckout(profile: Launch["profile"]) {
  if (profile.kind !== "development" || process.env["OCTAVE_DEV_PROFILES"] !== undefined || process.platform !== "darwin") return;
  prepareProfile(profile);
  try {
    writeFileSync(join(profile.root, ".checkout"), repositoryRoot, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

const day = 24 * 60 * 60 * 1000;
const grace = 14 * day;
const caches = ["Cache", "Code Cache", "GPUCache", "GraphiteDawnCache", "DawnGraphiteCache", "DawnWebGPUCache"];

function registeredProfiles() {
  const paths = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { cwd: repositoryRoot, encoding: "utf8" })
    .split("\0").filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9));
  // An inaccessible checkout can be on a detached volume. Skip cleanup if we cannot account for it.
  if (!paths.length) throw new Error("Missing Git worktree inventory");
  return paths.map((path) => developmentProfileId(path));
}

// Stop at the first recent write. For idle profiles keep the actual last write time.
function lastWrite(root: string, cutoff: number): number {
  const info = lstatSync(root);
  let latest = info.mtimeMs;
  if (latest < cutoff && info.isDirectory()) {
    for (const name of readdirSync(root)) {
      latest = Math.max(latest, lastWrite(join(root, name), cutoff));
      if (latest >= cutoff) break;
    }
  }
  return latest;
}

/** The desktop lock disappears on quit. A runner may still be waiting for permission. */
export function hasRunnerJournals(root: string) {
  const folder = join(root, "data/runners");
  const info = lstatSync(folder, { throwIfNoEntry: false });
  return !!info && (!info.isDirectory() || readdirSync(folder).some(name => name.endsWith(".db")));
}

/** Remove only output retired by this profile. Another dev server may still be starting. */
export function releaseDevBuild(profile: Launch["profile"], outDir: string) {
  const marker = ".waiting-for-runners";
  if (hasRunnerJournals(profile.root)) {
    writeFileSync(join(outDir, marker), profile.root, { mode: 0o600 });
    return;
  }
  rmSync(outDir, { recursive: true, force: true });
  const parent = dirname(outDir);
  const prefix = profile.id + "-";
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix) || !/^[0-9a-f]{8}$/.test(entry.name.slice(prefix.length))) continue;
    const directory = join(parent, entry.name);
    const file = join(directory, marker);
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file, "utf8") === profile.root) {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

export function profileStatus(root: string, id: string, registered: string[], now = Date.now()) {
  const stat = (name: string) => lstatSync(join(root, name), { throwIfNoEntry: false });
  if (!lstatSync(root).isDirectory() || !stat("octave-profile.json")?.isFile()) return;
  const marker = readProfileMarker(root);
  if (marker?.kind !== "development" || marker.id !== id || !/^[a-z0-9-]+-[a-f0-9]{10}(-[a-z0-9-]{1,28})?$/.test(id)) return;
  if (id.endsWith("-personal") || stat(".keep")) return "Protected";
  if (!stat("data")?.isDirectory() || !stat("user-data")?.isDirectory()) return "Unknown";
  if (stat("user-data/SingletonLock")) return "Locked";
  if (hasRunnerJournals(root)) return "Runners";
  // A checkout may contain uncommitted changes even if the controlling app is long gone.
  const implementations = stat("data/implementations");
  if (implementations && (!implementations.isDirectory() || readdirSync(join(root, "data/implementations")).length)) return "Implementations";
  if (registered.some((base) => id === base || id.startsWith(base + "-"))) return "Registered";
  const checkout = stat(".checkout");
  if (checkout && (!checkout.isFile() || existsSync(readFileSync(join(root, ".checkout"), "utf8")))) return "Checkout";
  return lastWrite(root, now - grace) >= now - grace ? "Recent" : "Eligible";
}

type Status = ReturnType<typeof profileStatus>;

function cachePlan(root: string, status: Status, now: number) {
  if (status !== "Recent" && status !== "Registered" && status !== "Checkout") return;
  const session = join(root, "session");
  if (!lstatSync(session, { throwIfNoEntry: false })?.isDirectory()) return;
  const paths = caches.map((name) => join(session, name)).filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory());
  if (!paths.length) return;
  const latest = lastWrite(root, now - day);
  if (latest < now - day) return { paths, latest, session };
}

export function clearIdleCaches(root: string, id: string, registered: string[], now = Date.now()) {
  const plan = cachePlan(root, profileStatus(root, id, registered, now), now);
  if (!plan) return 0;
  const { paths, latest, session } = plan;
  const { atime } = lstatSync(session);
  for (const path of paths) {
    if (lstatSync(join(root, "user-data/SingletonLock"), { throwIfNoEntry: false })) return 0;
    rmSync(path, { recursive: true, force: true });
  }
  // Removing directories changes session's mtime. Keep the 14-day clock tied to actual use.
  utimesSync(session, atime, latest / 1000);
  return paths.length;
}

export function inventory(registered = registeredProfiles()) {
  const folder = developmentProfilesFolder();
  if (!existsSync(folder)) return [];
  if (realpathSync(folder) !== folder) throw new Error("Refusing to scan a linked profile folder");
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) return [];
    const root = join(folder, entry.name);
    const now = Date.now();
    const status = profileStatus(root, entry.name, registered, now);
    const cachePaths = cachePlan(root, status, now)?.paths ?? [];
    return status ? [{ root, id: entry.name, status, cachePaths }] : [];
  });
}

export function cleanupProfiles() {
  if (process.platform !== "darwin" || process.env["OCTAVE_DEV_PROFILES"] !== undefined) return;
  try {
    const registered = registeredProfiles();
    for (const { id, root, status, cachePaths } of inventory(registered)) {
      if (cachePaths.length && clearIdleCaches(root, id, registered)) {
        console.log("Cleared inactive development caches", id);
      }
      if (status !== "Eligible" || profileStatus(root, id, registeredProfiles()) !== "Eligible") continue;
      execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", `
        ObjC.import('Foundation')
        function run(args) {
          if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(args[0]), null, null))
            throw Error("Could not move profile to Trash")
        }`, root]);
      console.log("Moved inactive development profile to Trash", id);
    }
  } catch (error) {
    console.warn("Development profile cleanup stopped.", error);
  }
}
