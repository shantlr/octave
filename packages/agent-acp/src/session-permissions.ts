import { mayInspectProcesses } from "./process-commands.ts";
import { standardCommand } from "./standard.ts";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { BackgroundWork, RequestPermissionSubject, SessionUpdate, type RequestPermissionRequest, type ToolCallUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { verifyRepository } from "@octave/core";
import type { Decision } from "@octave/contracts";
import type { SessionEvent } from "./events.ts";
import { researchTools, writeLimit } from "./providers.ts";
import { networkAccess, networkTool, runnerQuestion, shellCommand, type RunnerQuestion } from "./runner-question.ts";
import type { SessionOptions } from "./session.ts";
import { shortenPaths } from "./updates.ts";

type Command = ReturnType<typeof repeatableCommand>;
/**
 * `shell` is a command that a Brainstorm session or a session on a runner can ask about. Only Codex can ask for one outside of its
 * sandbox.
 */
interface Question extends RunnerQuestion {
  command: Command;
  sensitive?: string;
}
type Policy = { allow: string } | { deny: true } | Question;
type Emit = (event: Extract<SessionEvent, { type: "permission" | "permission-expired" | "blocked" }>) => void;
type Options = Pick<SessionOptions, "octie" | "role" | "runner" | "researchRoots" | "provider" | "cwd" | "approvedCommands">;

/** Only the adapter's one-time options are eligible. Remembered approvals live in Octave. */
export class SessionPermissions {
  readonly #options: Options;
  readonly #emit: Emit;
  readonly #open = new Map<string, (decision?: Decision) => void>();
  readonly #blocked = new Set<string>();
  /** Each thing that was refused is noted once, however often the agent tries. */
  readonly #noted = new Set<string>();
  readonly #edits = new Map<string, ToolCallUpdate>();
  readonly #commands = new CommandWatch();
  /** A program can open many connections to one address, and tries again after a denial. One answer counts for all of them. */
  readonly #hosts = new Map<string, Promise<Decision | undefined>>();
  readonly #deniedHosts = new Set<string>();
  readonly #opened = new Set<string>();
  #nextKey = 0;

  constructor(options: Options, emit: Emit) {
    this.#options = options;
    this.#emit = emit;
  }

  get pending() {
    return this.#open.size > 0;
  }

  async policy(request: RequestPermissionRequest, parent: boolean, allowOnce: string | undefined): Promise<Policy> {
    const { role, runner, provider, researchRoots, approvedCommands, cwd } = this.#options;
    // File reads go through the worker's single-read tool, including symlink resolution.
    if (this.#options.octie) return {deny:true};
    if (runner) {
      const question = allowOnce === undefined ? undefined : runnerQuestion(request, provider.backendId, cwd, runner.readOnly);
      return question ? { command: undefined, ...question } : { deny: true };
    }
    const shell = role === "brainstorm" && allowOnce !== undefined ? shellCommand(request, provider.backendId) : undefined;
    if (parent && allowOnce !== undefined && (role === "brainstorm" || role === "implementation")) {
      const operation = standardCommand(request, provider.backendId, cwd, researchRoots);
      if (operation === "routine") return { allow: allowOnce };
      if (operation && "sensitive" in operation) return { command: undefined, sensitive: operation.sensitive, ...(shell && { shell }) };
      if (operation && "projectPath" in operation && role === "brainstorm" &&
          await attachedPath(operation.projectPath, operation.projectPath, researchRoots)) return { allow: allowOnce };
    }
    // Every command of Claude Code comes here before it runs. Only an inspection of processes can leave its sandbox.
    if (shell && allowOnce !== undefined && provider.backendId === "claude-code" && !mayInspectProcesses(shell.text)) return { allow: allowOnce };
    const command = parent && allowOnce !== undefined && approvedCommands ? repeatableCommand(request, provider.backendId, cwd) : undefined;
    // Whatever it asks for, the person decides. A command of a subagent is never remembered.
    if (shell) return { command, shell };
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
    return { command };
  }

  /** Notes in the transcript that Octave refused something itself. The agent hears the same words as after a Deny. */
  block(request: RequestPermissionRequest) {
    const { subject } = request;
    const call = subject && RequestPermissionSubject.isToolCall(subject) ? subject.toolCall : undefined;
    if (call) this.#blocked.add(call.toolCallId);
    const command = subject && RequestPermissionSubject.isCommand(subject) ? subject.command : undefined;
    const title = command ?? describeCall(call) ?? request.title;
    this.#emitBlocked(title, call?.toolCallId);
    return title;
  }

  /** Hears of everything that the agent says about its tools. */
  watch(update: SessionUpdate) {
    if (this.#options.provider.backendId !== "claude-code") return;
    if (SessionUpdate.isToolCallUpdate(update)) this.#watchEdit(update);
    // The next command may ask again about an address that was denied to an earlier one.
    if (this.#options.runner && this.#commands.apply(update)) this.#deniedHosts.clear();
  }

  /**
   * Claude Code refuses edits outside of the workspace by itself, because Octave told it to, and then asks nothing.
   * Only the words of that setting or rule tell such a refusal from an edit that failed. An update leaves out what did not change.
   */
  #watchEdit(update: ToolCallUpdate) {
    const { role, runner, cwd } = this.#options;
    if (role !== "brainstorm" && !runner) return;
    const given = Object.fromEntries(Object.entries(update).filter(([, value]) => value != null));
    const call = { ...this.#edits.get(update.toolCallId), ...given } as ToolCallUpdate;
    if (!editTools.includes(call.name ?? "")) return;
    this.#edits.set(call.toolCallId, call);
    if (call.status !== "failed" || this.#blocked.has(call.toolCallId)) return;
    const reason = JSON.stringify(call.content ?? "");
    // The person can have rules of their own on a runner. Only this folder is protected by Octave.
    if (runner ? !runner.readOnly || !reason.includes(denyRule) || !isInside(runner.readOnly, editedFile(call.rawInput), cwd) : !reason.includes(writeLimit)) return;
    this.#blocked.add(call.toolCallId);
    this.#emitBlocked(describeCall(call) ?? "Edit", call.toolCallId);
  }

  #emitBlocked(title: string, activityId?: string) {
    if (this.#noted.has(title)) return;
    this.#noted.add(title);
    this.#emit({ type: "blocked", ...(activityId && { activityId }), key: `blocked-${++this.#nextKey}`, title: shortenPaths(title, this.#options.cwd) });
  }

  /** Undefined when nobody can answer any more. */
  async decide(request: RequestPermissionRequest, withdrawn: AbortSignal, question: Question): Promise<Decision | undefined> {
    const { host } = question;
    if (host === undefined) return this.#prompt(request, withdrawn, question);
    if (this.#deniedHosts.has(host)) return "deny";
    const known = this.#hosts.get(host);
    if (known) return known;
    const waiting = this.#commands.running;
    const answer = this.#prompt(request, withdrawn, question);
    this.#hosts.set(host, answer);
    const decision = await answer;
    this.#hosts.delete(host);
    if (decision === "deny") this.#deniedHosts.add(host);
    const { running } = this.#commands;
    if (decision === "allow" && waiting.length > 0 && !waiting.some((id) => running.includes(id))) this.#opened.add(host);
    return decision;
  }

  /** Addresses that were allowed when the command that needed them had given up already. The agent does not know about them. */
  takeOpened() {
    const hosts = [...this.#opened];
    this.#opened.clear();
    return hosts;
  }

  #prompt(request: RequestPermissionRequest, withdrawn: AbortSignal, { command, sensitive, shell, card }: Question) {
    const key = String(++this.#nextKey);
    return new Promise<Decision | undefined>((resolve) => {
      const expire = () => this.#expire(key);
      this.#open.set(key, (decision) => {
        withdrawn.removeEventListener("abort", expire);
        resolve(decision);
      });
      withdrawn.addEventListener("abort", expire, { once: true });
      const { title, detail } = describe(request);
      // Here the person knows the folder of the session. On a runner, the request says it each time.
      const directory = command?.directory ?? (shell?.directory === this.#options.cwd && !this.#options.runner ? undefined : shell?.directory);
      const description = card ?? (shell
        // The adapters shorten or describe some commands. A decision needs the whole one, and where it runs.
        ? { title: shell.text, detail: [shortenPaths(detail, this.#options.cwd), directory].filter(Boolean).join("\n"), ...(command && { canAllowSession: true }), ...(shell.outsideSandbox && { outsideSandbox: true }) }
        : command
        ? { title: command.text, detail: [shortenPaths(detail, this.#options.cwd), command.directory].filter(Boolean).join("\n"), canAllowSession: true }
        : { title: sensitive ?? shortenPaths(title, this.#options.cwd), detail: shortenPaths(detail, this.#options.cwd) });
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

/** Which commands of Claude Code are under way. One that takes too long goes on in the background after its call has ended. */
class CommandWatch {
  readonly #seen = new Set<string>();
  readonly #calls = new Set<string>();
  #background: string[] = [];

  get running() {
    return [...this.#calls, ...this.#background];
  }

  /** Returns whether a new command began. */
  apply(update: SessionUpdate) {
    if (SessionUpdate.isStateUpdate(update) && "background" in update && Array.isArray(update.background)) {
      this.#background = update.background.filter(BackgroundWork.isTerminal).map(({ terminalId }) => terminalId);
    }
    if (!SessionUpdate.isToolCallUpdate(update)) return false;
    const { toolCallId: id, name, status } = update;
    const isNew = name === "Bash" && !this.#seen.has(id);
    if (isNew) {
      this.#seen.add(id);
      this.#calls.add(id);
    }
    if (status === "completed" || status === "failed" || status === "cancelled") this.#calls.delete(id);
    return isNew;
  }
}

const editTools = ["Write", "Edit", "NotebookEdit"];
/** Claude Code names no rule when one of them refuses an edit. */
const denyRule = "denied by your permission settings";

const editedFile = (input: unknown) => (input && typeof input === "object" && "file_path" in input && typeof input.file_path === "string" ? input.file_path : undefined);

function isInside(folder: string, file: string | undefined, cwd: string) {
  return file !== undefined && resolve(cwd, file).startsWith(folder + sep);
}

function describeCall(call: ToolCallUpdate | undefined) {
  const title = call?.title?.trim() || call?.name || undefined;
  // Its title is only the host.
  if (call?.name === networkTool) return networkAccess(title ?? "an unknown address");
  const path = call?.kind === "edit" ? call.locations?.[0]?.path : undefined;
  // Codex calls every change "Edit files".
  return path && !title?.includes(path) ? `Edit ${path}` : title;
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
