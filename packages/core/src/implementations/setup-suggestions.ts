import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { maxSetupLength, type SetupSuggestion } from "@octave/contracts";

const locks = { "pnpm-lock.yaml": "pnpm", "yarn.lock": "yarn", "bun.lock": "bun", "bun.lockb": "bun", "package-lock.json": "npm" };

/** Whose lock file is there. Undefined for none, and for those of several. */
async function lockedManager(path: string) {
  const files = await readdir(path);
  const found = new Set(Object.entries(locks).flatMap(([file, manager]) => (files.includes(file) ? [manager] : [])));
  return found.size === 1 ? [...found][0] : undefined;
}

export async function setupSuggestions(path: string): Promise<SetupSuggestion[]> {
  try {
    const file = await open(join(path, "package.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024) return [];
      const data = JSON.parse(await file.readFile("utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) return [];
      const declared = data.devEngines?.packageManager;
      const named = (Array.isArray(declared) ? declared[0] : declared)?.name ?? data.packageManager;
      const known = named === undefined ? await lockedManager(path) : String(named).split("@")[0]!;
      const manager = known ?? "npm";
      if (!["npm", "pnpm", "yarn", "bun"].includes(manager)) return [];
      const rows: SetupSuggestion[] = [{ command: manager + " install", script: null, ...(known === undefined && { isGuess: true }) }];
      if (data.scripts && typeof data.scripts === "object" && !Array.isArray(data.scripts)) {
        for (const [script, body] of Object.entries(data.scripts)) {
          const command = manager + " run " + script;
          if (typeof body === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/.test(script) && command.length <= maxSetupLength) rows.push({ command, script });
        }
      }
      return rows;
    } finally {
      await file.close();
    }
  } catch {
    return [];
  }
}
