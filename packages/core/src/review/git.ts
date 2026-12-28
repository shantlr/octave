import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, sep } from "node:path";
import type { InspectResult, RepositoryProblem } from "@octave/contracts";

const defaultTimeout = 60_000;
const maxOutput = 256 * 1024 * 1024;

export class RepositoryError extends Error {
  override name = "RepositoryError";
  readonly reason: RepositoryProblem;

  constructor(reason: RepositoryProblem) {
    super(reason);
    this.reason = reason;
  }
}

export interface GitOptions {
  input?: string;
  /** More values of the configuration, which win over those of the repository. */
  config?: readonly (readonly [string, string])[];
  /** Such as another index. */
  variables?: Record<string, string>;
  signal?: AbortSignal | undefined;
  /** Milliseconds. A network needs more than a disk. */
  timeout?: number;
}

/**
 * Settings of a repository can start programs, and Git likes to refresh its index. Both could change something.
 * Hooks and monitors are off here. Filters depend on their names, so `readFilters` adds them.
 */
const safeConfig: readonly (readonly [string, string])[] = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  ["core.untrackedCache", "false"],
  ["core.quotePath", "false"],
  ["submodule.recurse", "false"],
];

function environment(config: GitOptions["config"] = [], variables: GitOptions["variables"] = {}) {
  const all = [...safeConfig, ...config];
  const { PATH, HOME, TMPDIR, XDG_CONFIG_HOME } = process.env;
  return {
    // Only these, so no variable of a terminal can point Git to another repository.
    ...(PATH !== undefined && { PATH }),
    ...(HOME !== undefined && { HOME }),
    ...(TMPDIR !== undefined && { TMPDIR }),
    ...(XDG_CONFIG_HOME !== undefined && { XDG_CONFIG_HOME }),
    LC_ALL: "C",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_LITERAL_PATHSPECS: "1",
    GIT_CONFIG_COUNT: String(all.length),
    ...Object.fromEntries(all.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]])),
    ...variables,
  };
}

/** Runs one command of Git that leaves the checkout, its index and its branches as they are. Resolves to `undefined` when Git answers with a plain "no", which is exit code 1. */
export function git(root: string, args: string[], { input, config, variables, signal, timeout = defaultTimeout }: GitOptions = {}) {
  return new Promise<Buffer | undefined>((resolve, reject) => {
    const child = execFile("git", ["--no-pager", "-C", root, ...args], { env: environment(config, variables), encoding: "buffer", timeout, maxBuffer: maxOutput, ...(signal && { signal }) }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (error.code === 1) return resolve(undefined);
      if (error.code === "ENOENT") return reject(new RepositoryError("git-missing"));
      const message = stderr.toString();
      reject(new RepositoryError(message.includes("dubious ownership") ? "not-trusted" : message.includes("not a git repository") || message.includes("must be run in a work tree") ? "not-a-repository" : "failed"));
    });
    // Git can end before it has read everything, and that error arrives above as well.
    child.stdin!.on("error", () => {});
    child.stdin!.end(input ?? "");
  });
}

export async function gitText(root: string, args: string[], options?: GitOptions) {
  return (await git(root, args, options))?.toString().replace(/\n$/, "");
}

/** Paths as Git gives them with `-z`. */
export async function gitPaths(root: string, args: string[], options?: GitOptions) {
  return splitNul(await git(root, args, options));
}

export const splitNul = (output: Buffer | undefined) => (output ? output.toString().split("\0").filter((part) => part !== "") : []);

async function realFolder(path: string) {
  const real = await realpath(path).catch(() => undefined);
  return real !== undefined && (await stat(real).catch(() => undefined))?.isDirectory() ? real : undefined;
}

/** Finds the checkout that a picked folder belongs to. */
export async function inspectRepository(path: string, signal?: AbortSignal): Promise<InspectResult> {
  try {
    const folder = await realFolder(path);
    if (folder === undefined) return { status: "rejected", reason: "missing" };
    const top = await gitText(folder, ["rev-parse", "--show-toplevel"], { signal });
    const root = top && (await realFolder(top));
    // A setting of the repository can name any other folder as its working tree.
    if (!root || (folder !== root && !folder.startsWith(root === sep ? sep : root + sep))) return { status: "rejected", reason: "not-a-repository" };
    return { status: "found", path: root, name: basename(root) || root };
  } catch (error) {
    if (error instanceof RepositoryError) return { status: "rejected", reason: error.reason };
    throw error;
  }
}

/** Before every read: the folder is still the top of a checkout, and still where it was. */
export async function verifyRepository(root: string, signal?: AbortSignal) {
  const found = await inspectRepository(root, signal);
  if (found.status === "rejected") throw new RepositoryError(found.reason);
  if (found.path !== root) throw new RepositoryError("not-a-repository");
}

export interface RepositorySettings extends GitOptions {
  /** Git ignores the line endings of text files, unless an attribute says something else. */
  convertsLines: boolean;
  /** Without this, the disk does not say who may run a file. */
  tracksMode: boolean;
}

/** What Git has to be told and asked before the first look. Every program that would convert files on their way into Git is turned off. Git LFS writes into the repository from there. */
export async function readSettings(root: string, signal?: AbortSignal): Promise<RepositorySettings> {
  const entries = splitNul(await git(root, ["config", "--null", "--get-regexp", "^(filter\\..*\\.(clean|smudge|process|required)|core\\.(autocrlf|filemode))$"], { signal }));
  const config: [string, string][] = [];
  let [convertsLines, tracksMode] = [false, true];
  // The last value wins.
  for (const entry of entries) {
    const end = entry.indexOf("\n");
    const key = end === -1 ? entry : entry.slice(0, end);
    const value = end === -1 ? "true" : entry.slice(end + 1).toLowerCase();
    if (key === "core.autocrlf") convertsLines = value === "input" || isOn(value);
    else if (key === "core.filemode") tracksMode = isOn(value);
    else config.push([key, key.endsWith(".required") ? "false" : ""]);
  }
  return { signal, config, convertsLines, tracksMode };
}

const isOn = (value: string) => !["false", "no", "off", "0", ""].includes(value);

/** Whether Git turns the line endings of a file into its own. "auto" means only when its content looks like text. */
export async function lineConversion(root: string, paths: readonly string[], settings: RepositorySettings) {
  const found = new Map<string, "always" | "auto" | "never">();
  if (paths.length === 0) return found;
  const parts = (await git(root, ["check-attr", "-z", "--stdin", "text", "eol"], { ...settings, input: paths.map((path) => `${path}\0`).join("") }))?.toString().split("\0") ?? [];
  const values = new Map<string, string>();
  for (let index = 0; index + 2 < parts.length; index += 3) values.set(`${parts[index + 1]} ${parts[index]}`, parts[index + 2]!);
  for (const path of paths) {
    const [text, eol] = [values.get(`text ${path}`), values.get(`eol ${path}`)];
    const isUnspecified = text === undefined || text === "unspecified";
    if (text === "unset") found.set(path, "never");
    else if (text === "auto") found.set(path, "auto");
    else if (!isUnspecified || eol === "lf" || eol === "crlf") found.set(path, "always");
    else found.set(path, settings.convertsLines ? "auto" : "never");
  }
  return found;
}

/** Many blobs from one process, by their ID. Undefined for those that are missing or above the limit. */
export async function readBlobs(root: string, ids: readonly string[], maxBytes: number, maxTotal: number, options: GitOptions) {
  const found = new Map<string, Buffer>();
  const sizes = (await gitText(root, ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], { ...options, input: ids.map((id) => `${id}\n`).join("") }))?.split("\n") ?? [];
  let total = 0;
  const wanted = sizes.flatMap((line) => {
    const [id, type, size] = line.split(" ");
    if (type !== "blob" || Number(size) > maxBytes || (total += Number(size)) > maxTotal) return [];
    return [id!];
  });
  if (wanted.length === 0) return found;
  const output = await git(root, ["cat-file", "--batch"], { ...options, input: wanted.map((id) => `${id}\n`).join("") });
  for (let at = 0; output && at < output.length; ) {
    const end = output.indexOf(10, at);
    const [id, , size] = output.subarray(at, end).toString().split(" ");
    found.set(id!, output.subarray(end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return found;
}

/** The object ID that Git would give this content. */
export function blobId(bytes: Uint8Array, idLength: number) {
  return createHash(idLength === 64 ? "sha256" : "sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function blobHash(size: number | bigint, idLength: number) {
  return createHash(idLength === 64 ? "sha256" : "sha1").update(`blob ${size}\0`);
}
