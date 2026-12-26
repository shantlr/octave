import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { launchVariable, type AgentAccess, type Launch, type MemoryAccess } from "../apps/desktop/src/main/launch.ts";
import { isScenarioName, scenarioNames, type ScenarioName } from "../packages/contracts/src/index.ts";

export const repositoryRoot = realpathSync(resolve(import.meta.dirname, ".."));
export const desktopRoot = join(repositoryRoot, "apps", "desktop");

export const newId = () => randomUUID().slice(0, 8);

export function electronPath({ hidden = false } = {}) {
  const path = createRequire(join(desktopRoot, "package.json"))("electron") as unknown as string;
  return hidden && process.platform === "darwin" ? backgroundElectron(path) : path;
}

/**
 * A copy of Electron that macOS treats as a background app from the first moment.
 * Octave could only ask for that after its start, when its Dock icon has already appeared.
 *
 * All worktrees share one copy. macOS checks every new copy at its first start, behind a "Verifying" window that takes
 * the keyboard for some seconds. A copy per worktree showed it for each new worktree, including those the tests create.
 */
function backgroundElectron(original: string) {
  const executable = "Contents/MacOS/Electron";
  const bundle = original.slice(0, -executable.length - 1);
  const version = execFileSync("plutil", ["-extract", "CFBundleVersion", "raw", join(bundle, "Contents/Info.plist")], { encoding: "utf8" }).trim();
  const folder = join(developmentFolder(), `background-electron-${version}`);
  const path = join(folder, "Electron.app", executable);
  if (existsSync(path)) return path;

  mkdirSync(dirname(folder), { recursive: true, mode: 0o700 });
  const draft = mkdtempSync(`${folder}-`);
  const copy = join(draft, "Electron.app");
  try {
    execFileSync("cp", ["-Rc", bundle, copy]);
    execFileSync("plutil", ["-replace", "LSUIElement", "-bool", "true", join(copy, "Contents/Info.plist")]);
    // The change breaks the signature, and macOS runs only signed code on Apple processors.
    execFileSync("codesign", ["--force", "--sign", "-", copy], { stdio: "pipe" });
    renameSync(draft, folder);
  } catch (error) {
    rmSync(draft, { recursive: true, force: true });
    // Another launcher can have finished the same copy in the meantime.
    if (!existsSync(path)) throw error;
  }
  return path;
}

/** Everything else stays out, so a provider key in the terminal never reaches Octave. */
const inheritedVariables = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR"];

export function launchEnvironment(launch: Launch) {
  const inherited = inheritedVariables.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]));
  return { ...Object.fromEntries(inherited), [launchVariable]: JSON.stringify(launch) } as Record<string, string>;
}

/** The same worktree always gets the same profile. A name adds a separate one. */
export function developmentProfileId(worktree: string, name?: string) {
  const path = realpathSync(worktree);
  const slug = slugify(basename(path)).slice(0, 40).replace(/-$/, "") || "worktree";
  const hash = createHash("sha256").update(path).digest("hex").slice(0, 10);
  return [slug, hash, ...(name === undefined ? [] : [name])].join("-");
}

/** Names are never shortened or rewritten, because two names could then share one profile. */
export function isProfileName(name: string) {
  return /^[a-z0-9][a-z0-9-]{0,27}$/.test(name);
}

function slugify(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Separate from any folder a daily Octave uses. */
export function developmentFolder() {
  const base = process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : (process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share"));
  return join(base, "Octave Development");
}

export function developmentProfilesFolder() {
  return process.env["OCTAVE_DEV_PROFILES"] ?? join(developmentFolder(), "profiles");
}

export function developmentProfile(name?: string): Launch["profile"] {
  if (name !== undefined && !isProfileName(name)) fail("A profile name has at most 28 lowercase letters, digits and hyphens, and does not start with a hyphen.");
  const folder = developmentProfilesFolder();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const id = developmentProfileId(repositoryRoot, name);
  return { id, root: join(realpathSync(folder), id), kind: "development" };
}

export function currentBranch() {
  try {
    return execFileSync("git", ["branch", "--show-current"], { cwd: repositoryRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "no branch";
  } catch {
    return "no branch";
  }
}

export function parseScenario(value: string | undefined): ScenarioName {
  if (isScenarioName(value)) return value;
  fail(`Unknown scenario: ${value}. Choose one of ${scenarioNames.join(", ")}.`);
}

export function parseAgents(value: string | undefined): { agents?: AgentAccess } {
  if (value === "samples") return {};
  if (value === "live") return { agents: { mode: value } };
  if (value === "replay") return { agents: { mode: value, recordings: join(repositoryRoot, "packages/agent-acp/recordings") } };
  fail(`Unknown agents: ${value}. Choose one of samples, replay, live.`);
}

/** `capture` costs nothing on top of a turn except the tool in it. Requests of their own need an allowance as well. */
export function parseMemory(value: string | undefined, tokens: string | undefined): { memory?: MemoryAccess } {
  if (value !== "off" && value !== "capture") fail(`Unknown memory setting: ${value}. Choose one of off, capture.`);
  if (tokens === undefined) return value === "off" ? {} : { memory: {} };
  if (value === "off") fail("--memory-tokens needs --memory capture.");
  if (!/^[1-9]\d{0,8}$/.test(tokens)) fail("--memory-tokens is a whole number of tokens for 24 hours.");
  return { memory: { tokensPerDay: Number(tokens) } };
}

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
