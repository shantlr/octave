import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { RequestPermissionSubject, type RequestPermissionRequest } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { listeners, processes, routine, sensitive } from "./diagnostics.ts";
import { leavesSandbox, sandboxExit } from "./permission-question.ts";

export function standardCommand({ subject, title }: RequestPermissionRequest, backend: string, cwd: string, roots: string[] = []) {
  if (!subject || !RequestPermissionSubject.isToolCall(subject)) return;
  const { kind, name, rawInput } = subject.toolCall;
  if (kind !== "execute" || !rawInput || typeof rawInput !== "object" || !("command" in rawInput) || typeof rawInput.command !== "string") return;
  let command = rawInput.command;
  const codex = backend === "codex";
  if (codex) {
    // Only process inspection needs a sandbox exception. Never accept a display title or prefix.
    if ((name != null && name !== "exec_command") || title !== "Run command?" || !("cwd" in rawInput) || rawInput.cwd !== cwd ||
      Object.keys(rawInput).some(key => key !== "command" && key !== "cwd")) return;
    const wrapped = /^\/bin\/(?:zsh|bash) -l?c '([^']+)'$/.exec(command);
    if (!wrapped) return;
    command = wrapped[1]!;
  } else if (backend !== "claude-code" || name !== "Bash" ||
    Object.keys(rawInput).some(key => key !== "command" && key !== "description" && key !== sandboxExit)) return;

  // The settings let exactly these out of the sandbox anyway. Every other command stays a question when it asks to leave.
  if (!codex && leavesSandbox(rawInput) && !processes.has(command) && !sensitive.has(command) && command !== listeners) return;
  if (processes.has(command)) return "routine";
  if (sensitive.has(command)) return { sensitive: command };
  if (codex) return;
  if (routine.has(command)) return "routine";

  // Bash can retain a previous cd. Only absolute operands have a known location.
  const match = /^(\/bin\/ls|\/usr\/bin\/stat|\/bin\/cat|\/usr\/bin\/grep -F -e [\w.-]+) (?:(\/[\w./-]+)|'(\/[\w./ -]+)')$/.exec(command);
  if (!match) return;
  const path = match[2] ?? match[3]!;
  const inside = (root: string) => {
    const part = relative(root, path);
    return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
  };
  const workspace = inside(cwd);
  if (!workspace && !roots.some(inside)) return;
  try {
    if (realpathSync.native(path) !== path) return;
    const info = statSync(path);
    if (!(info.isFile() || (info.isDirectory() && (match[1] === "/bin/ls" || match[1] === "/usr/bin/stat")))) return;
    if (!workspace) return { projectPath: path };
    if (realpathSync.native(cwd) === cwd) return "routine";
  } catch {
    return;
  }
}
