import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ScriptSuggestions } from "@octave/contracts/terminal";

type Manager = "npm" | "pnpm" | "yarn" | "bun";
const lockfiles: readonly [file: string, manager: Manager][] = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"], ["package-lock.json", "npm"], ["npm-shrinkwrap.json", "npm"]];

/** Names that these managers take for a command of their own, so such a script needs `run`. */
const builtIn = new Set("add approve-builds audit bin cache cat-file cat-index ci config create dedupe deploy dlx doctor env exec fetch find-hash help i import info init install licenses link list ln login logout ls node outdated pack patch patch-commit patch-remove plugin prune publish rebuild remove rm root run server set setup store unlink unplug up update upgrade version versions view why workspace workspaces".split(" "));

function managerOf(folder: string, wanted: unknown): Manager {
  const named = typeof wanted === "string" ? /^(npm|pnpm|yarn|bun)@/.exec(wanted)?.[1] : undefined;
  return (named as Manager | undefined) ?? lockfiles.find(([file]) => existsSync(join(folder, file)))?.[1] ?? "npm";
}

function commandFor(manager: Manager, script: string) {
  const name = /^[\w:./@-]+$/.test(script) ? script : `'${script.replaceAll("'", `'\\''`)}'`;
  if (manager === "npm" || manager === "bun") return manager === "npm" && ["start", "test"].includes(script) ? `npm ${script}` : `${manager} run ${name}`;
  return builtIn.has(script) ? `${manager} run ${name}` : `${manager} ${name}`;
}

/** What `package.json` offers in this folder. Read each time, because the work changes it. */
export function readScripts(folder: string): ScriptSuggestions {
  const file = "package.json";
  if (!existsSync(join(folder, file))) return { file: null, scripts: [] };
  try {
    const { scripts, packageManager } = JSON.parse(readFileSync(join(folder, file), "utf8")) as { scripts?: unknown; packageManager?: unknown };
    if (typeof scripts !== "object" || scripts === null) return { file, scripts: [] };
    const manager = managerOf(folder, packageManager);
    const entries = Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string");
    return { file, scripts: entries.map(([name, does]) => ({ name, command: commandFor(manager, name), does })) };
  } catch {
    // Half written by an agent, for example. Any command can still be typed.
    return { file, scripts: [] };
  }
}
