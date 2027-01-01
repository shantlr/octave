import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { RequestPermissionSubject, type RequestPermissionRequest, type ToolCallUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackendId } from "./events.ts";

export interface PermissionQuestion {
  shell?: { text: string; directory?: string; outsideSandbox: boolean };
  /** An address that a command of Claude Code wants to reach from inside of its sandbox. */
  host?: string;
  /** What the person reads, when it is no command as in `shell`. */
  card?: { title: string; detail: string };
}

export const networkTool = "SandboxNetworkAccess";
const fileTools = ["Read", "Glob", "Grep", "Write", "Edit", "NotebookEdit"];
export const networkAccess = (host: string) => `Network access to ${host}`;

/** The most that a person can be expected to read before a decision. */
const longestInput = 4000;

/**
 * What the person decides about, in words that show all of it. `readOnly` are the folders that the session otherwise only reads.
 * Undefined only for a request that does not say all of what it wants, because nobody can decide about that.
 */
export function permissionQuestion(request: RequestPermissionRequest, backend: BackendId, cwd: string, readOnly: string[] = []): PermissionQuestion | undefined {
  const shell = shellCommand(request, backend);
  if (shell) return { shell };
  const { subject } = request;
  if (!subject || !RequestPermissionSubject.isToolCall(subject)) return undefined;
  const call = subject.toolCall;
  if (backend === "codex") return codexQuestion(request, call, cwd, readOnly);
  const input = isRecord(call.rawInput) ? call.rawInput : {};
  if (call.name === networkTool) {
    const host = textIn(input, "host");
    return host === undefined ? undefined : { host, card: { title: networkAccess(host), detail: "Every command of the agent can reach this address until the run ends." } };
  }
  if (call.name === "Write" || call.name === "Edit" || call.name === "NotebookEdit") return editQuestion([textIn(input, "file_path") ?? textIn(input, "notebook_path")], cwd, readOnly);
  return readQuestion(call.name, input, cwd) ?? toolQuestion(call, input);
}

/** Any other tool. Its input says what it would do, so the person sees all of it. */
function toolQuestion({ name, title }: ToolCallUpdate, input: Record<string, unknown>): PermissionQuestion | undefined {
  // These have a question of their own, unless they do not say which file they are about.
  if (!name || name === "Bash" || fileTools.includes(name) || Object.keys(input).length === 0) return undefined;
  const text = JSON.stringify(input, null, 1);
  return text.length > longestInput ? undefined : { card: { title: title?.trim() || name, detail: `Only for this one request.\n${name}\n${text}` } };
}

function codexQuestion({ title, description }: RequestPermissionRequest, call: ToolCallUpdate, cwd: string, readOnly: string[]): PermissionQuestion | undefined {
  if (title === "Make edits?" && call.kind === "edit") return editQuestion((call.locations ?? []).map(({ path }) => path), cwd, readOnly, description);
  const input = isRecord(call.rawInput) ? call.rawInput : {};
  const card = (name: string, ...detail: (string | null | undefined)[]) => ({ card: { title: name, detail: detail.filter(Boolean).join("\n") } });
  const command = textIn(input, "command");
  const directory = textIn(input, "cwd");
  if (title === "Allow network access?") {
    // The input has no address when the program does not speak HTTP.
    const host = /^(?:https?|socks5Tcp|socks5Udp) network access to (\S+)$/.exec(call.title ?? "")?.[1];
    if (!host || !hasOnly(input, ["command", "cwd", "url"])) return undefined;
    return card(networkAccess(host), "Only for this one request.", command && withoutShell(command), directory, description);
  }
  if (title === "Run command?") {
    const added = hasOnly(input, ["command", "cwd", "additionalPermissions"]) ? describePermissions(input["additionalPermissions"], readOnly) : undefined;
    if (!added || !command || !directory) return undefined;
    return card(withoutShell(command), "Runs in the sandbox, with more permissions for this one command:", ...added, directory, description);
  }
  if (title === "Grant permissions?" && call.name === "request_permissions") {
    const added = hasOnly(input, ["permissions", "cwd", "environmentId"]) ? describePermissions(input["permissions"], readOnly) : undefined;
    return added && card("More permissions for the sandbox", ...added, "Every command can use them until the current turn of the agent ends.", description);
  }
  return undefined;
}

function editQuestion(paths: (string | undefined)[], cwd: string, readOnly: string[], reason?: string | null): PermissionQuestion | undefined {
  const files = paths.map((path) => (path === undefined ? undefined : placeOf(path, cwd)));
  const known = files.filter((file) => file !== undefined);
  if (known.length === 0 || known.length < files.length) return undefined;
  const [first] = known;
  // Each agent only asks about a file of the workspace when it protects that file itself, as in .git.
  const isInside = known.every(({ real }) => isWithin(cwd, real));
  const isReadOnly = known.some(({ real }) => readOnly.some((folder) => isWithin(folder, real)));
  return { card: {
    title: known.length === 1 ? `Edit ${first!.path}` : `Edit ${known.length} files`,
    detail: [`Warning: ${isInside ? "a protected file of the workspace" : "outside the workspace"}. Only for this one edit.`, isReadOnly && readOnlyNote, ...(known.length === 1 ? leadsTo(first!) : known.flatMap((file) => [file.path, ...leadsTo(file)])), reason].filter(Boolean).join("\n"),
  } };
}

function readQuestion(name: string | null | undefined, input: Record<string, unknown>, cwd: string): PermissionQuestion | undefined {
  const isSearch = name === "Glob" || name === "Grep";
  if (!isSearch && name !== "Read") return undefined;
  const target = isSearch ? textIn(input, "path") ?? cwd : textIn(input, "file_path");
  const place = target === undefined ? undefined : placeOf(target, cwd);
  if (!place) return undefined;
  const pattern = textIn(input, "pattern");
  // Only the names of files. The pattern of Grep is what it looks for inside of them.
  const names = name === "Glob" ? pattern : name === "Grep" ? textIn(input, "glob") : undefined;
  const leaves = names !== undefined && (isAbsolute(names) || names.startsWith("~") || names.split("/").includes(".."));
  if (isWithin(cwd, place.real) && !leaves) return undefined;
  return { card: {
    title: isSearch ? `Search in ${place.path}` : `Read ${place.path}`,
    detail: [`Outside the workspace. Only for this one ${isSearch ? "search" : "read"}.`, ...leadsTo(place), isSearch && pattern && `${name}: ${pattern}`, name === "Grep" && names && `Files: ${names}`].filter(Boolean).join("\n"),
  } };
}

const readOnlyNote = "This changes a project that the session otherwise only reads.";

/** One line for each permission. Undefined when there is none, or when one of them is not clear. */
function describePermissions(profile: unknown, readOnly: string[]): string[] | undefined {
  if (!isRecord(profile) || !hasOnly(profile, ["network", "fileSystem"])) return undefined;
  const { network, fileSystem } = profile;
  const lines = new Set<string>();
  if (network != null) {
    if (!isRecord(network) || !hasOnly(network, ["enabled"])) return undefined;
    if (network["enabled"] === true) lines.add("Network access to every address");
  }
  if (fileSystem != null) {
    if (!isRecord(fileSystem) || !hasOnly(fileSystem, ["read", "write", "entries", "globScanMaxDepth"])) return undefined;
    const listed = (["read", "write"] as const).flatMap((access) => listIn(fileSystem, access).map((path) => ({ access, path: { type: "path", path } })));
    for (const entry of [...listed, ...listIn(fileSystem, "entries")]) {
      const line = describeEntry(entry, readOnly);
      if (!line) return undefined;
      lines.add(line);
    }
  }
  return lines.size > 0 ? [...lines] : undefined;
}

function describeEntry(entry: unknown, readOnly: string[]) {
  if (!isRecord(entry) || !isRecord(entry["path"])) return undefined;
  const { access, path } = entry;
  const verb = access === "read" ? "Read" : access === "write" ? "Read and edit" : access === "deny" ? "No access to" : undefined;
  if (!verb) return undefined;
  if (path["type"] === "path") {
    const place = typeof path["path"] === "string" && isAbsolute(path["path"]) ? placeOf(path["path"], "/") : undefined;
    if (!place) return undefined;
    const opens = access === "write" && readOnly.some((folder) => isWithin(folder, place.real) || isWithin(place.real, folder));
    return [`${verb} ${place.path}`, ...leadsTo(place), ...(opens ? [readOnlyNote] : [])].join("\n");
  }
  // Nothing tells for sure that these leave the project alone.
  const note = access === "write" && readOnly.length > 0 ? "\nThis can include a project that the session otherwise only reads." : "";
  if (path["type"] === "glob_pattern" && textIn(path, "pattern")) return `${verb} everything that matches ${String(path["pattern"])}${note}`;
  const special = path["type"] === "special" && isRecord(path["value"]) ? path["value"]["kind"] : undefined;
  const place = special === "root" ? "every file on this machine" : special === "tmpdir" ? "the temporary folder" : special === "slash_tmp" ? "/tmp" : undefined;
  return place && `${verb} ${place}${note}`;
}

interface Place {
  path: string;
  /** Where it is when every link is followed. */
  real: string;
}

/** The last parts of a path may not exist yet. Undefined when a link leads nowhere, because nobody can tell what it would create. */
function placeOf(given: string, cwd: string): Place | undefined {
  const path = resolve(cwd, given);
  const missing: string[] = [];
  for (let current = path; ; current = dirname(current)) {
    try {
      return { path, real: join(realpathSync.native(current), ...missing) };
    } catch {
      if (dirname(current) === current || lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined;
      missing.unshift(basename(current));
    }
  }
}

const leadsTo = ({ path, real }: Place) => (path === real ? [] : [`Leads to ${real}`]);

function isWithin(folder: string, real: string) {
  const root = placeOf(folder, "/")?.real ?? folder;
  return real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));

function textIn(value: Record<string, unknown>, key: string) {
  const text = value[key];
  return typeof text === "string" && text.trim() ? text : undefined;
}

/** Anything but a list counts as one unclear entry. */
function listIn(value: Record<string, unknown>, key: string): unknown[] {
  const list = value[key];
  return list == null ? [] : Array.isArray(list) ? list : [undefined];
}

/** How a command of Claude Code asks to run outside of its sandbox. */
export const sandboxExit = "dangerouslyDisableSandbox";
export const leavesSandbox = (input: object) => (input as Record<string, unknown>)[sandboxExit] === true;

/** The whole command of a request that a person can decide about. Anything with further permissions is none. */
export function shellCommand({ subject, title }: RequestPermissionRequest, backend: string): PermissionQuestion["shell"] {
  if (!subject) return;
  if (backend === "codex") {
    let text: unknown;
    let directory: unknown;
    if (RequestPermissionSubject.isCommand(subject)) ({ command: text, cwd: directory } = subject);
    else if (RequestPermissionSubject.isToolCall(subject)) {
      const { kind, rawInput } = subject.toolCall;
      if (kind !== "execute" || title !== "Run command?" || !rawInput || typeof rawInput !== "object") return;
      if (Object.keys(rawInput).some(key => key !== "command" && key !== "cwd")) return;
      ({ command: text, cwd: directory } = rawInput as Record<string, unknown>);
    }
    if (typeof text !== "string" || !text.trim() || typeof directory !== "string") return;
    // Codex runs everything else in its sandbox without asking.
    return { text: withoutShell(text), directory, outsideSandbox: true };
  }
  if (!RequestPermissionSubject.isToolCall(subject)) return;
  const { name, rawInput } = subject.toolCall;
  if (name !== "Bash" || !rawInput || typeof rawInput !== "object" || !("command" in rawInput)) return;
  if (typeof rawInput.command !== "string" || !rawInput.command.trim()) return;
  return { text: rawInput.command, outsideSandbox: leavesSandbox(rawInput) };
}

/** Codex passes a command to the shell of the system as one argument. Any other form stays as it is. */
export function withoutShell(command: string) {
  const text = /^\/(?:usr\/)?bin\/(?:ba|z)?sh -l?c (?:'([^']+)'|"((?:[^"\\]|\\[\s\S])+)")$/.exec(command);
  return text?.[1] ?? text?.[2]?.replace(/\\([$`"\\\n])/g, (_, escaped: string) => escaped === "\n" ? "" : escaped) ?? command;
}
