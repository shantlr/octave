import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import type { ProfileKind } from "@octave/contracts";
import { LaunchError, type Launch } from "./launch.ts";
import { installedApp } from "./update-record.ts";

/** The same worktree always gets the same profile. A name adds a separate one. */
export function developmentProfileId(worktree: string, name?: string) {
  const path = realpathOrUndefined(worktree) ?? worktree;
  const slug = basename(path).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "") || "worktree";
  const hash = createHash("sha256").update(path).digest("hex").slice(0, 10);
  return [slug, hash, ...(name === undefined ? [] : [name])].join("-");
}

/**
 * A packaged build that is not installed can come from a branch with a database of its own. In the personal profile it would
 * upgrade the data to something that the installed app cannot open.
 */
export function packagedLaunch(appData: string, executable: string, checkout: string): Launch {
  if (executable.startsWith(`${installedApp}/`)) return personalLaunch(appData);
  mkdirSync(appData, { recursive: true, mode: 0o700 });
  const folder = join(realpathSync(appData), "Octave Development", "profiles");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const id = developmentProfileId(checkout, "packaged");
  return { profile: { id, kind: "development", root: join(folder, id) }, launchId: randomUUID(), branch: "", scenario: "empty", hidden: false, agents: { mode: "live" } };
}

/** Only the installed desktop app selects this profile. Development overrides never enter here. */
export function personalLaunch(appData: string): Launch {
  mkdirSync(appData, { recursive: true, mode: 0o700 });
  const parent = join(realpathSync(appData), "Octave");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  return {
    profile: { id: "personal", kind: "personal", root: join(parent, "personal") },
    launchId: randomUUID(), branch: "", scenario: "empty", hidden: false, agents: { mode: "live" },
  };
}

const markerName = "octave-profile.json";
const folders = ["user-data", "session", "data", "logs", "tmp", "downloads", "crashes"] as const;

/** Without anything that a person would miss, so they are made again. */
const replaceable: ReadonlySet<string> = new Set(["logs", "tmp", "crashes"]);

export type ProfilePaths = Record<(typeof folders)[number], string>;

/** Creates or verifies a profile folder. Throws before anything is written when the folder is not clearly this profile. */
export function prepareProfile({ root, id, kind }: Launch["profile"]): ProfilePaths {
  if (!isAbsolute(root) || normalize(root) !== root) throw new LaunchError("The profile folder must be an absolute path");
  if (basename(root) !== id) throw new LaunchError("The profile folder does not carry the profile ID");
  const parent = dirname(root);
  if (realpathOrUndefined(parent) !== parent) throw new LaunchError("The folder for profiles does not exist or goes through a link");

  if (lstatSync(root, { throwIfNoEntry: false }) === undefined) create(root, id, kind);
  verify(root, id, kind);
  return Object.fromEntries(folders.map((name) => [name, join(root, name)])) as ProfilePaths;
}

/** Appears complete or not at all, so two first launches at once cannot see half a profile. */
function create(root: string, id: string, kind: ProfileKind) {
  const draft = mkdtempSync(join(dirname(root), ".new-profile-"));
  try {
    for (const name of folders) mkdirSync(join(draft, name), { mode: 0o700 });
    writeFileSync(join(draft, markerName), JSON.stringify({ format: 1, id, kind }), { mode: 0o600 });
    renameSync(draft, root);
  } catch (error) {
    rmSync(draft, { recursive: true, force: true });
    if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new LaunchError("The profile folder could not be created");
  }
}

function verify(root: string, id: string, kind: ProfileKind) {
  if (!isFolder(root)) throw new LaunchError("The profile folder is not a folder");
  const marker = readProfileMarker(root);
  if (!marker) throw new LaunchError("The folder exists, but it is not an Octave profile");
  if (marker.id !== id || marker.kind !== kind) throw new LaunchError("The folder belongs to another profile");
  for (const name of folders) {
    const path = join(root, name);
    if (replaceable.has(name)) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new LaunchError(`The ${name} folder of the profile is a link`);
      try {
        mkdirSync(path, { recursive: true, mode: 0o700 });
      } catch {
        // Octave works without its logs. Without the others, whatever needs them says so.
        if (name !== "logs") throw new LaunchError(`The ${name} folder of the profile could not be created`);
      }
      continue;
    }
    if (!isFolder(path)) throw new LaunchError(`The ${name} folder of the profile is missing or a link`);
  }
}

export function readProfileMarker(root: string): { id: unknown; kind: unknown } | undefined {
  try {
    const marker = JSON.parse(readFileSync(join(root, markerName), "utf8")) as { format: unknown; id: unknown; kind: unknown };
    return marker.format === 1 ? marker : undefined;
  } catch {
    return undefined;
  }
}

function isFolder(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

function realpathOrUndefined(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}
