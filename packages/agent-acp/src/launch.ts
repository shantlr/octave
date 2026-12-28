import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { adapterEnvironment, installedAdapter, startAdapter, type AdapterCommand } from "./adapter.ts";
import type { Provider } from "./providers.ts";

/**
 * Usually takes about 100 ms, and holds up the process of the core for that long. macOS checks a newly installed Codex
 * on its first start, which alone takes 4 to 6 seconds.
 */
const listTimeout = 20_000;
const nowhere = "http://127.0.0.1:9";

/** The command and settings that start an agent for Octave. `from` is a file whose package depends on the adapter. */
export function agentCommand(provider: Provider, from: string, cwd: string, extra: Record<string, string> = {}): AdapterCommand {
  const command = installedAdapter(provider.packageName, from);
  const env = { ...command.env, ...provider.env, ...extra };
  return { ...command, env: provider.backendId === "codex" ? withoutPersonalServers(command, env, cwd) : env };
}

export function startAgent(provider: Provider, from: string, cwd: string, extra?: Record<string, string>) {
  return startAdapter(agentCommand(provider, from, cwd, extra), cwd);
}

/**
 * Codex adds its settings to those of the person, so an empty list of MCP servers changes nothing. Each server has to
 * be turned off by its name. Throws when the names cannot be read, because the servers would then run unseen.
 */
function withoutPersonalServers({ command, args }: AdapterCommand, env: Record<string, string>, cwd: string) {
  const codex = createRequire(realpathSync(args[0]!)).resolve("@openai/codex/bin/codex.js");
  // The adapter trusts the folder of a session by itself, so the servers of a project count as well.
  const trusted = `projects={${JSON.stringify(cwd)}={trust_level="trusted"}}`;
  // The list asks every server on the web how to sign in there. This address answers nobody, so they never hear of Octave.
  const offline = { HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, ALL_PROXY: nowhere };
  const output = execFileSync(command, [codex, "-c", trusted, "mcp", "list", "--json"], {
    cwd,
    env: adapterEnvironment(process.env, { ...env, ...offline }),
    encoding: "utf8",
    timeout: listTimeout,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const servers = JSON.parse(output) as { name: string; transport: { type: string } }[];
  const config = JSON.parse(env["CODEX_CONFIG"] ?? "{}") as Record<string, unknown>;
  return { ...env, CODEX_CONFIG: JSON.stringify({ ...config, mcp_servers: Object.fromEntries(servers.map(({ name, transport }) => [name, turnedOff(transport.type)])) }) };
}

/** Codex refuses a server without a command or an address. The real one can be missing, when it belongs to a plugin or was just removed. */
function turnedOff(transport: string) {
  return { enabled: false, ...(transport === "stdio" ? { command: "/usr/bin/false" } : { url: nowhere }) };
}
