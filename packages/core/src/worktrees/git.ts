import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { WorktreeError } from "./errors.ts";

/** Hook files could install packages or change files, and a monitor could report an old state. */
const settings = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "submodule.recurse=false",
  "protocol.allow=never",
  "worktree.useRelativePaths=false",
  // Git looks for new files itself before it removes a worktree, but only with this setting.
  "status.showUntrackedFiles=normal",
  // LFS would download, and it is often not in the PATH of an app. Its files stay pointers.
  "filter.lfs.process=",
  "filter.lfs.smudge=",
  "filter.lfs.required=false",
].flatMap((setting) => ["-c", setting]);

interface GitOptions {
  input?: string;
  /** Exit codes that are an answer instead of a failure. */
  accepts?: number[];
  /** Keeps every byte of file names, which need not be UTF-8 on Linux. Such text may only go back into Git or a Buffer. */
  isRaw?: boolean;
  variables?: Record<string, string>;
}

/** Runs Git without a shell, a network, a prompt or the caller's `GIT_*` variables, which could point to another repository. */
export function git(folder: string, args: string[], { input, accepts = [], isRaw = false, variables = {} }: GitOptions = {}): Promise<{ code: number; output: string }> {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
  const env = {
    ...Object.fromEntries(inherited),
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    // For reflogs. Who makes a commit says so with its variables.
    GIT_COMMITTER_NAME: "Octave",
    GIT_COMMITTER_EMAIL: "octave@localhost",
    ...variables,
  };
  const encoding = isRaw ? "latin1" : "utf8";
  return new Promise((done, reject) => {
    const child = execFile("git", ["-C", folder, ...settings, ...args], { env, encoding, maxBuffer: 256 * 1024 * 1024 }, (error, output, errors) => {
      if (!error) return done({ code: 0, output });
      if (error.code === "ENOENT") return reject(new WorktreeError("git-unavailable", "Git was not found. Install Git and make sure it is in PATH."));
      if (typeof error.code === "number" && accepts.includes(error.code)) return done({ code: error.code, output });
      // The arguments can contain paths, so the message only names the command.
      reject(new WorktreeError("git-failed", `git ${args[0]} failed (${error.code ?? error.signal}). See what Git printed, then try again.`, { gitOutput: errors.slice(0, 4000) }));
    });
    // Git can finish before it has read everything, and its exit code already tells about that.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "", encoding);
  });
}

/** Git also runs hooks from its configuration, and those can only be turned off by name. */
export async function disabledHooks(folder: string): Promise<[string, string][]> {
  const { output } = await git(folder, ["config", "--name-only", "-z", "--get-regexp", "^hook\\..+\\."], { accepts: [1] });
  const hooks = [...new Set(output.split("\0").filter((name) => name !== "").map((name) => name.slice(0, name.lastIndexOf("."))))];
  return hooks.map((hook) => [`${hook}.enabled`, "false"]);
}

/** For commands that change something. */
export async function changeGit(folder: string, args: string[], options: GitOptions = {}) {
  const hooks = await disabledHooks(folder);
  const off = hooks.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]]);
  return git(folder, args, { ...options, variables: { ...options.variables, GIT_CONFIG_COUNT: String(hooks.length), ...Object.fromEntries(off) } });
}

export async function hasRef(folder: string, ref: string) {
  return (await git(folder, ["show-ref", "--verify", "--quiet", ref], { accepts: [1] })).code === 0;
}

/** The commit of a full ref name, or undefined when there is no such ref. */
export async function commitOf(folder: string, ref: string) {
  // Git would also read "x-3-g<hash>" as that commit, without any ref of this name.
  if (!(await hasRef(folder, ref))) return undefined;
  const { code, output } = await git(folder, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { accepts: [1] });
  return code === 0 ? output.trim() : undefined;
}

export interface GitWorktree {
  path: string;
  head: string | undefined;
  /** Full ref name. Undefined when no branch is checked out. */
  branch: string | undefined;
  /** Undefined when it is not locked. */
  lockReason: string | undefined;
}

export async function listWorktrees(commonDir: string): Promise<GitWorktree[]> {
  const { output } = await git(commonDir, ["worktree", "list", "--porcelain", "-z"]);
  return output
    .split("\0\0")
    .filter((entry) => entry !== "")
    .map((entry) => {
      const fields = new Map(
        entry.split("\0").map((line) => {
          const space = line.indexOf(" ");
          return space === -1 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
        }),
      );
      return { path: fields.get("worktree") ?? "", head: fields.get("HEAD"), branch: fields.get("branch"), lockReason: fields.get("locked") };
    });
}

/** Git's private folder of one linked worktree. */
export interface AdminFolder {
  folder: string;
  /** Undefined when Git was stopped before it wrote the link. */
  checkout: string | undefined;
  isComplete: boolean;
  lockReason: string | undefined;
  /** Written by Octave. It goes away with the folder, so a worktree that somebody makes again at the same path lacks it. */
  token: string | undefined;
}

const tokenFile = "octave-token";

/** Appears complete or not at all, because half a token would make our own worktree look foreign. */
export function writeToken({ folder }: AdminFolder, token: string) {
  const draft = join(folder, `${tokenFile}.new`);
  writeFileSync(draft, `${token}\n`, { mode: 0o600, flush: true });
  renameSync(draft, join(folder, tokenFile));
}

/** Checked out somewhere, or part of a rebase or bisect that will come back to it. During those, `git worktree list` does not name the branch. */
export async function isBranchInUse(commonDir: string, ref: string) {
  if ((await listWorktrees(commonDir)).some(({ branch }) => branch === ref)) return true;
  const waiting = ["rebase-merge/head-name", "rebase-apply/head-name", "rebase-merge/update-refs", "BISECT_START"];
  return [commonDir, ...listAdminFolders(commonDir).map(({ folder }) => folder)].some((folder) =>
    waiting.some((file) => readIfPresent(join(folder, file))?.split("\n").some((line) => line === ref || `refs/heads/${line}` === ref)),
  );
}

/** `git worktree list` leaves out half-made worktrees, and it does not tell which folder belongs to a path. */
export function listAdminFolders(commonDir: string): AdminFolder[] {
  const parent = join(commonDir, "worktrees");
  return namesInFolder(parent).map((name) => {
    const folder = join(parent, name);
    const link = readIfPresent(join(folder, "gitdir"));
    return {
      folder,
      checkout: link === undefined || link === "" ? undefined : dirname(resolve(folder, link)),
      // Git writes zeros into HEAD first, and the branch at the end.
      isComplete: ["gitdir", "commondir"].every((file) => existsSync(join(folder, file))) && !/^0*$/.test(readIfPresent(join(folder, "HEAD")) ?? ""),
      lockReason: readIfPresent(join(folder, "locked")),
      token: readIfPresent(join(folder, tokenFile)),
    };
  });
}

/** Git deletes the folder with its last worktree, maybe right now. */
function namesInFolder(folder: string) {
  try {
    return readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function readIfPresent(path: string) {
  try {
    return readFileSync(path, "utf8").replace(/\n$/, "");
  } catch {
    return undefined;
  }
}
