import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { adapterEnvironment, installedAdapter, killGroup, startAdapter, startAdapterLater, type Adapter, type AdapterCommand } from "./adapter.ts";
import type { Provider } from "./providers.ts";

/** Usually takes about 100 ms. macOS checks a newly installed Codex on its first start, which alone takes 4 to 6 seconds. */
const listTimeout = 20_000;
const nowhere = "http://127.0.0.1:9";

interface LaunchOptions {
  /** Ends the preparation. */
  signal?: AbortSignal;
  /** Milliseconds for the list of the person's servers. */
  timeout?: number;
}

/** The command and settings that start an agent for Octave. `from` is a file whose package depends on the adapter. */
export async function agentCommand(provider: Provider, from: string, cwd: string, extra: Record<string, string> = {}, options: LaunchOptions = {}): Promise<AdapterCommand> {
  const command = plainCommand(provider, from, extra);
  return provider.backendId === "codex" ? withoutPersonalServers(command, cwd, options) : command;
}

/** Returns at once. Codex itself starts only after the person's servers are known, and never when they cannot be read. */
export function startAgent(provider: Provider, from: string, cwd: string, extra: Record<string, string> = {}, options: Omit<LaunchOptions, "signal"> = {}): Adapter {
  const command = plainCommand(provider, from, extra);
  if (provider.backendId !== "codex") return startAdapter(command, cwd);
  return startAdapterLater((signal) => withoutPersonalServers(command, cwd, { ...options, signal }), cwd);
}

function plainCommand(provider: Provider, from: string, extra: Record<string, string>) {
  const command = installedAdapter(provider.packageName, from);
  return { ...command, env: { ...command.env, ...provider.env, ...extra } };
}

/**
 * Codex adds its settings to those of the person, so an empty list of MCP servers changes nothing. Each server has to
 * be turned off by its name. Rejects when the names cannot be read, because the servers would then run unseen.
 */
async function withoutPersonalServers(adapter: AdapterCommand & { env: Record<string, string> }, cwd: string, options: LaunchOptions): Promise<AdapterCommand> {
  const { command, args, env } = adapter;
  const codex = createRequire(realpathSync(args[0]!)).resolve("@openai/codex/bin/codex.js");
  // The adapter trusts the folder of a session by itself, so the servers of a project count as well.
  const trusted = `projects={${JSON.stringify(cwd)}={trust_level="trusted"}}`;
  // The list asks every server on the web how to sign in there. This address answers nobody, so they never hear of Octave.
  const offline = { HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, ALL_PROXY: nowhere };
  const output = await read(command, [codex, "-c", trusted, "mcp", "list", "--json"], cwd, adapterEnvironment(process.env, { ...env, ...offline }), options);
  const servers = JSON.parse(output) as { name: string; transport: { type: string } }[];
  const config = JSON.parse(env["CODEX_CONFIG"] ?? "{}") as Record<string, unknown>;
  return { ...adapter, env: { ...env, CODEX_CONFIG: JSON.stringify({ ...config, mcp_servers: Object.fromEntries(servers.map(({ name, transport }) => [name, turnedOff(transport.type)])) }) } };
}

/** What a program prints. Rejects unless it ends by itself, in time and without an error. Nothing of it is left then. */
function read(command: string, args: string[], cwd: string, env: Record<string, string>, { signal, timeout = listTimeout }: LaunchOptions) {
  return new Promise<string>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("The preparation was stopped"));
    // Codex is a script that starts the real program, so both have to end.
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"], detached: true });
    let output = "";
    const kill = () => killGroup(child.pid);
    const stop = (error: Error) => {
      kill();
      child.stdout.destroy();
      settle();
      reject(error);
    };
    const abort = () => stop(new Error("The preparation was stopped"));
    const timer = setTimeout(() => stop(new Error("The servers were not listed in time")), timeout);
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      process.off("exit", kill);
    };
    signal?.addEventListener("abort", abort, { once: true });
    process.once("exit", kill);
    child.stdout.setEncoding("utf8").on("data", (text: string) => (output += text));
    child.once("error", stop);
    child.once("close", (code) => {
      settle();
      if (code === 0) resolve(output);
      else reject(new Error("The servers could not be listed"));
    });
  });
}

/** Codex refuses a server without a command or an address. The real one can be missing, when it belongs to a plugin or was just removed. */
function turnedOff(transport: string) {
  return { enabled: false, ...(transport === "stdio" ? { command: "/usr/bin/false" } : { url: nowhere }) };
}
