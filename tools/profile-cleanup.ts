import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

const grace = 14 * 24 * 60 * 60 * 1000;

function registeredProfiles() {
  const paths = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { cwd: repositoryRoot, encoding: "utf8" })
    .split("\0").filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9));
  // An inaccessible checkout can be on a detached volume. Skip cleanup if we cannot account for it.
  if (!paths.length) throw new Error("Missing Git worktree inventory");
  return paths.map((path) => developmentProfileId(path));
}

function recent(root: string, cutoff: number): boolean {
  const info = lstatSync(root);
  if (info.mtimeMs >= cutoff) return true;
  return info.isDirectory() && readdirSync(root).some((name) => recent(join(root, name), cutoff));
}

export function profileStatus(root: string, id: string, registered: string[], now = Date.now()) {
  const stat = (name: string) => lstatSync(join(root, name), { throwIfNoEntry: false });
  if (!lstatSync(root).isDirectory() || !stat("octave-profile.json")?.isFile()) return;
  const marker = readProfileMarker(root);
  if (marker?.kind !== "development" || marker.id !== id || !/^[a-z0-9-]+-[a-f0-9]{10}(-[a-z0-9-]{1,28})?$/.test(id)) return;
  if (registered.some((base) => id === base || id.startsWith(base + "-"))) return "Registered";
  const checkout = stat(".checkout");
  if (checkout && (!checkout.isFile() || existsSync(readFileSync(join(root, ".checkout"), "utf8")))) return "Checkout";
  if (id.endsWith("-personal") || stat(".keep")) return "Protected";
  if (!stat("data")?.isDirectory() || !stat("user-data")?.isDirectory()) return "Unknown";
  if (stat("user-data/SingletonLock")) return "Locked";
  // A checkout may contain uncommitted changes even if the controlling app is long gone.
  const implementations = stat("data/implementations");
  if (implementations && (!implementations.isDirectory() || readdirSync(join(root, "data/implementations")).length)) return "Implementations";
  return recent(root, now - grace) ? "Recent" : "Eligible";
}

export function inventory() {
  const folder = developmentProfilesFolder();
  if (!existsSync(folder)) return [];
  if (realpathSync(folder) !== folder) throw new Error("Refusing to scan a linked profile folder");
  const registered = registeredProfiles();
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) return [];
    const root = join(folder, entry.name);
    const status = profileStatus(root, entry.name, registered);
    return status ? [{ root, id: entry.name, status }] : [];
  });
}

export function cleanupProfiles() {
  if (process.platform !== "darwin" || process.env["OCTAVE_DEV_PROFILES"] !== undefined) return;
  try {
    for (const { id, root, status } of inventory()) {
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
