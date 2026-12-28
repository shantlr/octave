import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { BackendId } from "./backends.ts";

const programs: Record<BackendId, string> = { "claude-code": "claude", codex: "codex" };

/** Whether one of these folders has the program of an agent. */
export function hasProgram(backendId: BackendId, folders: string[]) {
  return folders.some((folder) => {
    const file = join(folder, programs[backendId]);
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

/** Looks each time, so an agent that was just installed counts without a new start of Octave. */
export function isInstalled(backendId: BackendId) {
  return hasProgram(backendId, programFolders(process.env["PATH"] ?? "", homedir()));
}

/** An app opened from Finder gets a short PATH without the folders of a person, so the usual ones are added. */
export function programFolders(path: string, home: string) {
  // A package that brings a copy along says nothing about the person.
  const named = path.split(delimiter).filter((folder) => isAbsolute(folder) && !folder.includes("node_modules"));
  const usual = [".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin", ".volta/bin", ".asdf/shims", ".local/share/mise/shims", "Library/pnpm", "Library/pnpm/bin"].map((folder) => join(home, folder));
  // One folder for each version of Node.
  const versions = [
    [join(home, ".nvm/versions/node"), "bin"],
    [join(home, ".local/share/fnm/node-versions"), "installation/bin"],
    [join(home, "Library/Application Support/fnm/node-versions"), "installation/bin"],
  ].flatMap(([root, bin]) => list(root!).map((version) => join(root!, version, bin!)));
  const apps = ["/Applications", join(home, "Applications")].map((folder) => join(folder, "Codex.app/Contents/Resources"));
  return [...new Set([...named, "/opt/homebrew/bin", "/usr/local/bin", ...usual, ...versions, ...apps])];
}

function list(folder: string) {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
