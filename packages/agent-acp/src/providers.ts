import { listeners, processes, sensitive } from "./diagnostics.ts";
import type { QuotaPool } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { BackendId } from "./backends.ts";

/** What differs between the two adapters. Everything else follows the protocol. */
export interface Provider {
  backendId: BackendId;
  packageName: string;
  env: Record<string, string>;
  /** Names of the adapter's own settings. */
  options: { model: string; thinking: string; mode: string };
  /** Always set. Without it, a session starts in the mode of the person's own settings, which may approve everything by itself. */
  mode: string;
  /** The part of the quota that every model uses. Others are for one model, or cost extra. */
  planPool: string;
  sessionMeta?: Record<string, unknown>;
  /** Settings of a session whose model is offered no tool at all, and that is not kept. Missing when the agent has no such settings. */
  isolatedMeta?: Record<string, unknown>;
  /** Set on the copy from `isolated`. */
  isIsolated?: true;
  /**
   * How a message reaches the agent while it works. A `prompt` says by itself when it was read, but starts a turn when it
   * comes too late. Only the `extension` of Codex can promise that it never does.
   */
  steering: "prompt" | "extension";
  /** Claude Code puts off a message that arrives during a permission, and then starts a second turn for it. */
  holdsSteeringForPermission: boolean;
  /** Claude Code's adapter answers without any quota data when it could not read it. Codex's says that it failed. */
  hidesFailedQuota: boolean;
}

export const webTools = ["WebSearch", "WebFetch"];
export const readingTools = ["Read", "Glob", "Grep", ...webTools];

export const researchTools = [...readingTools, "Agent"];
const researchOptions = {
  settingSources: [],
  strictMcpConfig: true,
  tools: researchTools,
  agents: {
    researcher: { description: "Investigate a factual question without changing anything.", prompt: "Read only. Report evidence and uncertainties to the parent. Never publish or modify anything.", tools: readingTools },
  },
};

/** Claude Code names this setting when it refuses an edit because of it. */
export const writeLimit = "blockWritesOutsideWorkingDirectories";

// Sandbox exclusions only make process data visible. A command leaves the sandbox only when each of its parts is on that list,
// so nothing that follows one of them can write outside of it. Force even normally silent Bash
// calls through SessionPermissions before they can execute. In Brainstorm it answers by itself for all that stays in the sandbox.
function restrictedShell(gitFolders: string[] = []) {
  const protectedPaths = gitFolders.filter(folder => folder.endsWith("/.git/objects"))
    .map(folder => folder.slice(0, -"/.git/objects".length) + "/.claude");
  return {
    sandbox: {
      enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false,
      excludedCommands: [...processes, listeners, ...sensitive],
      filesystem: { allowWrite: gitFolders, denyWrite: protectedPaths },
    },
    settings: { permissions: { ask: ["Bash"], [writeLimit]: true } },
  };
}

const claudeCode: Provider = {
  backendId: "claude-code",
  packageName: "@agentclientprotocol/claude-agent-acp",
  // The most that it accepts. It says nothing while it tries again, but the turn that began goes on by itself after a short outage.
  env: { CLAUDE_CODE_MAX_RETRIES: "15" },
  options: { model: "model", thinking: "effort", mode: "mode" },
  mode: "default",
  planPool: "plan",
  steering: "prompt",
  holdsSteeringForPermission: true,
  hidesFailedQuota: true,
  sessionMeta: {
    claudeCode: {
      options: researchOptions,
    },
  },
  isolatedMeta: {
    // Takes the place of the instructions for coding, which describe tools and a project.
    systemPrompt: "You turn records of a discussion into a structured brief. You answer with one JSON object.",
    claudeCode: { options: { settingSources: [], strictMcpConfig: true, tools: [], maxTurns: 1, persistSession: false } },
  },
};

/**
 * Has no `isolatedMeta`. With every feature off, Codex 2.17 still offers its models a way to run code, to patch files and to
 * start other agents. Those come from its list of models, and no setting takes them away.
 */
const codex: Provider = {
  backendId: "codex",
  packageName: "@agentclientprotocol/codex-acp",
  env: {
    CODEX_CONFIG: JSON.stringify({ features: { hooks: false, apps: false, plugins: false, memories: false }, project_doc_max_bytes: 0 }),
  },
  options: { model: "model", thinking: "reasoning_effort", mode: "mode" },
  // Commands run in a sandbox that cannot write or reach the network. Everything beyond that asks.
  mode: "read-only",
  planPool: "codex",
  steering: "extension",
  holdsSteeringForPermission: false,
  hidesFailedQuota: false,
};

export const providers: Record<BackendId, Provider> = { "claude-code": claudeCode, codex };

export function writingMode(provider: Provider, auto = false) {
  if (provider.backendId === "claude-code") return auto ? "auto" : "acceptEdits";
  return auto ? "agent" : "workspace-write";
}

/**
 * The same agent for a checkout that was made for its work. Auto delegates review to the adapter. Octave still asks about any request the adapter forwards.
 * Settings of the person stay out, and so do servers and hooks of the repository, because those run without a question.
 */
export function writing(provider: Provider, { path, gitFolders, autoPermissions }: { path: string; gitFolders: string[]; autoPermissions?: boolean }): Provider {
  if (provider.backendId === "claude-code") {
    return {
      ...provider,
      mode: writingMode(provider, autoPermissions),
      sessionMeta: { claudeCode: { options: { ...(!autoPermissions && restrictedShell(gitFolders)), settingSources: [], strictMcpConfig: true, tools: [...readingTools, "Edit", "Write", "Bash"] } } },
    };
  }
  const config = JSON.parse(provider.env["CODEX_CONFIG"]!) as Record<string, unknown>;
  const inCheckout = {
    // The adapter reads each of these from the settings of the person and of the repository unless it is set here.
    // The sandbox covers the checkout. A commit also writes to these folders of the person's repository.
    sandbox_workspace_write: { writable_roots: gitFolders, network_access: false, exclude_tmpdir_env_var: false, exclude_slash_tmp: false },
    // Otherwise the adapter trusts the checkout, and Codex starts the servers that a `.codex/config.toml` in it names.
    projects: { [path]: { trust_level: "untrusted" } },
  };
  return { ...provider, mode: writingMode(provider, autoPermissions), env: { ...provider.env, CODEX_CONFIG: JSON.stringify({ ...config, ...inCheckout }) } };
}

/** Never grant write access to additional research directories. Claude edits are checked by Session. Claude and its helper use the web without asking. */
export function brainstorming(provider: Provider, path: string): Provider {
  if (provider.backendId === "claude-code") {
    return { ...provider, sessionMeta: { claudeCode: { options: { ...researchOptions, ...restrictedShell(), tools: [...researchTools, "Write", "Edit", "Bash"], allowedTools: webTools } } } };
  }
  const sandbox = writing(provider, { path, gitFolders: [] });
  const config = JSON.parse(sandbox.env["CODEX_CONFIG"]!);
  // Shell here-documents need scratch space, even when the target itself is writable.
  const temp = `${path}/.tmp`;
  config.shell_environment_policy = { set: { TMPDIR: temp, TMPPREFIX: `${temp}/zsh` } };
  config.sandbox_workspace_write.exclude_tmpdir_env_var = true;
  config.sandbox_workspace_write.exclude_slash_tmp = true;
  return { ...sandbox, env: { ...sandbox.env, CODEX_CONFIG: JSON.stringify(config) } };
}

/** The name under which agents see the server that Octave offers itself. */
export const toolServer = "octave";

/** The same agent, which may also call the tool of Octave without asking. Everything else stays as it was. Codex reads that from the tool itself. */
export function offering(provider: Provider, ...names: string[]): Provider {
  if (provider.backendId !== "claude-code") return provider;
  const { claudeCode } = provider.sessionMeta as { claudeCode: { options: { allowedTools?: string[] } } };
  return { ...provider, sessionMeta: { claudeCode: { options: { ...claudeCode.options, allowedTools: [...(claudeCode.options.allowedTools ?? []), ...names.map(name => `mcp__${toolServer}__${name}`)] } } } };
}

/** Additional roots are for reading. Never trust their local settings or start their servers. */
export function researching(provider: Provider, roots: string[] = []): Provider {
  if (provider.backendId !== "codex") return provider;
  const config = JSON.parse(provider.env["CODEX_CONFIG"]!) as Record<string, unknown>;
  const projects = { ...config["projects"] as object, ...Object.fromEntries(roots.map((root) => [root, { trust_level: "untrusted" }])) };
  return { ...provider, env: { ...provider.env, CODEX_CONFIG: JSON.stringify({ ...config, web_search: "cached", projects }) } };
}

/** A fresh handoff has no history to resume. Codex rejects creation if it cannot be ephemeral. */
export function drafting(provider: Provider): Provider {
  const sessionMeta = provider.backendId === "codex"
    ? { codex: { ephemeral: true } }
    : { claudeCode: { options: { ...researchOptions, allowedTools: ["WebSearch", "Agent(researcher)"], persistSession: false } } };
  return { ...provider, sessionMeta };
}

/** The same agent without tools. Undefined when it cannot work like that. */
export function isolated({ isolatedMeta, ...provider }: Provider): Provider | undefined {
  return isolatedMeta && { ...provider, sessionMeta: isolatedMeta, isIsolated: true };
}

const paidPools = ["extra_usage", "credits"];

/** Paid credits can take over when a plan is used up. Octave has to stop before that. */
export function isPlanUsedUp(provider: Provider, pools: QuotaPool[], modelId: string | null) {
  return pools.some(({ poolId, state }) => {
    if (state !== "exhausted" || paidPools.includes(poolId)) return false;
    // The backend's default can be any model, so then each pool counts.
    if (poolId === provider.planPool || modelId === null || modelId === "default") return true;
    return modelId.includes(poolId.split("_").at(-1)!);
  });
}
