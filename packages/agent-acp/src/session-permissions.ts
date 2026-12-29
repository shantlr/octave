import { standardCommand } from "./standard.ts";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { RequestPermissionSubject, type RequestPermissionRequest } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { verifyRepository } from "@octave/core";
import type { Decision } from "@octave/contracts";
import type { SessionEvent } from "./events.ts";
import { researchTools } from "./providers.ts";
import type { SessionOptions } from "./session.ts";
import { shortenPaths } from "./updates.ts";

type Command = ReturnType<typeof repeatableCommand>;
type Policy = { allow: string } | { deny: true } | { command: Command; sensitive?: string };
type Emit = (event: Extract<SessionEvent, { type: "permission" | "permission-expired" }>) => void;
type Options = Pick<SessionOptions, "role" | "researchRoots" | "provider" | "cwd" | "approvedCommands">;

/** Only the adapter's one-time options are eligible. Remembered approvals live in Octave. */
export class SessionPermissions {
  readonly #options: Options;
  readonly #emit: Emit;
  readonly #open = new Map<string, (decision?: Decision) => void>();
  #nextKey = 0;

  constructor(options: Options, emit: Emit) {
    this.#options = options;
    this.#emit = emit;
  }

  get pending() {
    return this.#open.size > 0;
  }

  async policy(request: RequestPermissionRequest, parent: boolean, allowOnce: string | undefined): Promise<Policy> {
    const { role, provider, researchRoots, approvedCommands, cwd } = this.#options;
    if (parent && allowOnce !== undefined && (role === "brainstorm" || role === "implementation")) {
      const operation = standardCommand(request, provider.backendId, cwd, researchRoots);
      if (operation === "routine") return { allow: allowOnce };
      if (operation && "sensitive" in operation) return { command: undefined, sensitive: operation.sensitive };
      if (operation && "projectPath" in operation && role === "brainstorm" &&
          await attachedPath(operation.projectPath, operation.projectPath, researchRoots)) return { allow: allowOnce };
    }
    if (role === "brainstorm" || role === "discussion" || role === "draft") {
      const { subject } = request;
      const tool = provider.backendId === "claude-code" && subject && RequestPermissionSubject.isToolCall(subject) ? subject.toolCall : undefined;
      const brainstorm = role === "brainstorm";
      if (allowOnce !== undefined && tool) {
        if (brainstorm && parent && (tool.name === "Write" || tool.name === "Edit") && workspaceEdit(tool.rawInput, cwd)) return { allow: allowOnce };
        if ((brainstorm || (role === "draft" && tool.name === "Read")) && await sharedRead(tool.name, tool.rawInput, researchRoots)) return { allow: allowOnce };
      }
      if (role === "draft" || !researchTools.includes(tool?.name ?? "")) return { deny: true };
    }
    return { command: parent && allowOnce !== undefined && approvedCommands ? repeatableCommand(request, provider.backendId, cwd) : undefined };
  }

  prompt(request: RequestPermissionRequest, withdrawn: AbortSignal, command: Command, sensitive?: string) {
    const key = String(++this.#nextKey);
    return new Promise<Decision | undefined>((resolve) => {
      const expire = () => this.#expire(key);
      this.#open.set(key, (decision) => {
        withdrawn.removeEventListener("abort", expire);
        resolve(decision);
      });
      withdrawn.addEventListener("abort", expire, { once: true });
      const { title, detail } = describe(request);
      const description = command
        ? { title: command.text, detail: [shortenPaths(detail, this.#options.cwd), command.directory].filter(Boolean).join("\n"), canAllowSession: true }
        : { title: sensitive ?? shortenPaths(title, this.#options.cwd), detail: shortenPaths(detail, this.#options.cwd) };
      const { subject } = request;
      const activityId = subject && RequestPermissionSubject.isToolCall(subject) ? subject.toolCall.toolCallId : undefined;
      this.#emit({ type: "permission", key, ...description, ...(activityId !== undefined && { activityId }) });
    });
  }

  answer(key: string, decision: Decision) {
    const resolve = this.#open.get(key);
    this.#open.delete(key);
    resolve?.(decision);
  }

  expireAll() {
    for (const key of [...this.#open.keys()]) this.#expire(key);
  }

  #expire(key: string) {
    const resolve = this.#open.get(key);
    if (!resolve) return;
    this.#open.delete(key);
    this.#emit({ type: "permission-expired", key });
    resolve();
  }
}

export function workspaceEdit(input: unknown, cwd: string) {
  if (!input || typeof input !== "object" || !("file_path" in input) || typeof input.file_path !== "string") return false;
  const path = input.file_path;
  if (!path.startsWith(cwd + sep)) return false;
  let current = cwd;
  try {
    for (const part of path.slice(cwd.length + 1).split(sep)) {
      if (!part || part === "." || part === "..") return false;
      current += sep + part;
      const info = lstatSync(current, { throwIfNoEntry: false });
      if (info && !info.isDirectory() && !(current === path && info.isFile() && info.nlink === 1)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function validRepository(root: string) {
  try {
    if (realpathSync.native(root) !== root) return false;
    await verifyRepository(root);
    return true;
  } catch {
    return false;
  }
}

async function sharedRead(name: string | null | undefined, input: unknown, roots: string[] = []) {
  if (!input || typeof input !== "object") return false;
  const search = name === "Glob" || name === "Grep";
  const target = search && "path" in input ? input.path : name === "Read" && "file_path" in input ? input.file_path : undefined;
  if (typeof target !== "string" || !isAbsolute(target)) return false;
  // A directory grant only covers searches relative to that directory.
  const glob = name === "Glob" && "pattern" in input ? input.pattern : name === "Grep" && "glob" in input ? input.glob : undefined;
  if (glob !== undefined && (typeof glob !== "string" || isAbsolute(glob) || glob.includes("..") || glob.startsWith("~"))) return false;
  try {
    const file = realpathSync.native(target);
    const info = statSync(file);
    if (!info.isFile() && !(search && info.isDirectory())) return false;
    return await attachedPath(target, file, roots);
  } catch {
    return false;
  }
}

async function attachedPath(target: string, file: string, roots: string[] = []) {
  for (const root of roots) {
    const path = relative(root, file);
    if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) continue;
    if (await validRepository(root)) {
      try {
        return realpathSync.native(target) === file;
      } catch {
        return false;
      }
    }
  }
  return false;
}

// Display titles can omit arguments. Only the structured input can authorize a retry.
function repeatableCommand({ subject, sessionId, title }: RequestPermissionRequest, backend: string, cwd: string) {
  if (!subject) return;
  let text: unknown;
  let directory: unknown;
  if (RequestPermissionSubject.isCommand(subject)) {
    text = subject.command;
    directory = subject.cwd;
  } else if (RequestPermissionSubject.isToolCall(subject)) {
    const { kind, name, rawInput } = subject.toolCall;
    if (kind !== "execute" || !rawInput || typeof rawInput !== "object" || !("command" in rawInput)) return;
    // Claude Bash omits its current directory, which can change during the session.
    if (backend !== "codex" || (name != null && name !== "exec_command") || title !== "Run command?" || !("cwd" in rawInput)) return;
    if (Object.keys(rawInput).some(key => key !== "command" && key !== "cwd")) return;
    text = rawInput.command;
    directory = rawInput.cwd;
  }
  if (typeof text !== "string" || typeof directory !== "string" || !isAbsolute(directory) || directory.includes("\0")) return;
  // Recognize simple development invocations only. Keep the wrapper and every argument in the key.
  const invocation = /^\/(?:usr\/)?bin\/(?:ba|z)?sh -l?c (['"])([^'"]+)\1$/.exec(text)?.[2] ?? text;
  if (!/^[\w./:@=+ -]+$/.test(invocation)) return;
  if (!/^(?:pnpm|npm|yarn) (?:run )?(?:test(?::[\w-]+)?|build|lint|typecheck|install)(?: |$)/.test(invocation)
    && !/^(?:\/[\w./-]+\/)?node tools\/e2e\.ts(?: |$)/.test(invocation)) return;
  // Resolve again on every retry. A symlink can change even when the command and cwd are identical.
  try {
    const root = realpathSync.native(cwd);
    const target = realpathSync.native(directory);
    const path = relative(root, target);
    if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) return;
    // A replacement checkout or directory can have exactly the same canonical path.
    const workspace = statSync(root, { bigint: true });
    const working = target === root ? workspace : statSync(target, { bigint: true });
    if (!working.isDirectory()) return;
    const key = JSON.stringify([sessionId, subject.type, text, directory, root, target,
      String(workspace.dev), String(workspace.ino), String(working.dev), String(working.ino)]);
    return { text, directory, key };
  } catch {
    // When the directory cannot be verified, only offer a one-time decision.
    return;
  }
}

function describe({ title, description, subject }: RequestPermissionRequest) {
  // Codex gives every command the same title, so the command itself comes first.
  if (subject && RequestPermissionSubject.isCommand(subject)) return { title: subject.command, detail: [title, description].filter(Boolean).join("\n") };
  if (subject && RequestPermissionSubject.isToolCall(subject)) {
    const { name, title: call } = subject.toolCall;
    return { title: call ?? title, detail: [name, title, description].filter((part) => part && part !== call).join("\n") };
  }
  return { title, detail: description ?? "" };
}
