import { spawn } from "node:child_process";
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { installedAdapter, startAdapter } from "./adapter.ts";
import { sandboxExit } from "./permission-question.ts";
import { toolServer, type Provider } from "./providers.ts";

/** Where an agent works while Octave can be away for any time, and what it may do there. */
export interface UnattendedPlace {
  kind: "implementation" | "brainstorm" | "discussion";
  /** It works here. */
  folder: string;
  /** The checkout. A brainstorm only reads it. */
  project: string;
  /** The person's profile puts other versions first, and the PATH of this process has the ones of the project. */
  hasTools?: true;
  /** The worker hides the sockets of the machine and of other sessions from every command here, and refuses one without a network of its own. */
  isPrivate?: true;
}

/** What Octave itself waits for has no limit, because the Mac can be closed. These are the most that the agents accept. */
const longest = { claudeMs: 2_147_483_647, codexSeconds: 2_147_483 };

/** Everything in a folder, in the form of the permission rules. They read a path as in .gitignore, and // starts at the root. */
const everythingIn = (folder: string) => `/${folder.replace(/[\\*?[\]]/g, "\\$&")}/**`;

/**
 * Codex allows sockets, also those of a server on the same machine, only with its proxy. The proxy knows no address, so the
 * network stays closed. Without the proxy, `network_access` would open it, and the sandbox of the worker then starts no command.
 */
const codexSockets = {
  sandbox_workspace_write: { network_access: true, exclude_slash_tmp: true },
  features: { network_proxy: { enabled: true, dangerously_allow_all_unix_sockets: true } },
};

/**
 * The settings of an agent on a runner. It works in its sandbox without a question, and `SessionPermissions` decides about the rest.
 * Settings of the person on that machine count, except for the servers of a repository.
 */
export function unattended(provider: Provider, { kind, folder, project, hasTools, isPrivate }: UnattendedPlace): Provider {
  const isWriting = kind !== "discussion";
  if (provider.backendId === "codex") {
    // Only the person may let a command out of the sandbox, whatever the settings on that machine say.
    const config = { forced_login_method: "chatgpt", model_provider: "openai", approval_policy: "on-request", approvals_reviewer: "user", projects: { [folder]: { trust_level: "untrusted" } }, ...(hasTools && { allow_login_shell: false }), ...(isPrivate && codexSockets) };
    return { ...provider, mode: isWriting ? "workspace-write" : "read-only", env: { CODEX_CONFIG: JSON.stringify(config) } };
  }
  const permissions = {
    // Before `autoAllowBashIfSandboxed` counts, Claude Code reads the command and asks when a variable hides a file name, as in
    // `cat > "$TMPDIR/edit.py"`. This rule answers that. Its sandbox, its own warnings and an `ask` or `deny` rule of the person still count.
    // A command that asks to leave the sandbox is a question in any case, because `ask` comes before `allow`.
    ...(kind === "implementation" && { allow: ["Bash"], ask: [`Bash(${sandboxExit}:true)`] }),
    // A rule and not another working folder, because acceptEdits would also cover that one. No rule on that machine can open it silently.
    ...(kind === "brainstorm" && { allow: [`Read(${everythingIn(project)})`], ask: [`Edit(${everythingIn(project)})`] }),
  };
  const options = {
    settingSources: ["user"],
    strictMcpConfig: true,
    tools: ["Read", "Glob", "Grep", ...(isWriting ? ["Edit", "Write"] : []), ...(kind === "implementation" ? ["Bash"] : [])],
    ...(isWriting && { sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: kind === "implementation", autoAllowBashIfSandboxed: true, ...(isPrivate && { network: { allowAllUnixSockets: true } }) } }),
    ...(isWriting && { settings: { permissions } }),
  };
  return { ...provider, mode: isWriting ? "acceptEdits" : "default", env: { ...provider.env, MCP_TOOL_TIMEOUT: String(longest.claudeMs), CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0" }, sessionMeta: { claudeCode: { options } } };
}

/** Each of these would send a bill instead of using the subscription. */
const keys = ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

export function runnerEnvironment(source: NodeJS.ProcessEnv) {
  return Object.fromEntries(Object.entries(source).filter(([name, value]) => value !== undefined && !keys.includes(name))) as Record<string, string>;
}

/**
 * Starts an agent with the environment of its machine. `folder` is private to the run. `relay` is a program that calls `relayCodex`
 * with its arguments.
 */
export function startUnattended(provider: Provider, from: string, cwd: string, { folder, relay }: { folder: string; relay: string[] }) {
  const command = installedAdapter(provider.packageName, from);
  const env: Record<string, string> = { ...runnerEnvironment(process.env), ...command.env, ...provider.env };
  if (provider.backendId === "codex") {
    // The package manager can have linked the adapter, and its Codex lies beside the real one.
    const codex = createRequire(realpathSync(command.args[0]!)).resolve("@openai/codex/bin/codex.js");
    env["CODEX_PATH"] = join(folder, "codex");
    // The adapter takes one path and no arguments.
    writeFileSync(env["CODEX_PATH"], `#!/bin/sh\nexec ${[...relay, codex].map(quoted).join(" ")} "$@"\n`);
    chmodSync(env["CODEX_PATH"], 0o700);
  }
  return startAdapter({ ...command, env }, cwd, { keepsErrors: true });
}

const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** Codex has a limit of its own for a tool, and its adapter cannot change that. A tool of Octave waits for the person. */
export function unattendedRequest(line: string) {
  if (!line.includes(`"mcp_servers"`)) return line;
  const message = JSON.parse(line) as { params?: { config?: { mcp_servers?: Record<string, Record<string, unknown>> } } };
  const server = message.params?.config?.mcp_servers?.[toolServer];
  if (!server) return line;
  server["tool_timeout_sec"] = longest.codexSeconds;
  return JSON.stringify(message);
}

/** Runs Codex between the adapter and this process. Resolves to its exit code. */
export function relayCodex([codex, ...args]: string[]) {
  const child = spawn(process.execPath, [codex!, ...args], { stdio: ["pipe", "inherit", "inherit"] });
  child.stdin.on("error", () => {});
  createInterface({ input: process.stdin }).on("line", (line) => child.stdin.write(`${unattendedRequest(line)}\n`)).on("close", () => child.stdin.end());
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  return new Promise<number>((resolve) => {
    child.once("error", () => resolve(1));
    child.once("exit", (code) => resolve(code ?? 1));
  });
}
