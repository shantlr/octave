import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { maxSetupLength, type SetupSuggestion } from "@octave/contracts";

export async function setupSuggestions(path: string): Promise<SetupSuggestion[]> {
  try {
    const file = await open(join(path, "package.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024) return [];
      const data = JSON.parse(await file.readFile("utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) return [];
      const manager = data.packageManager === undefined ? "npm" : String(data.packageManager).split("@")[0];
      if (!manager || !["npm", "pnpm", "yarn", "bun"].includes(manager)) return [];
      const rows: SetupSuggestion[] = [{ command: manager + " install", script: null }];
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
