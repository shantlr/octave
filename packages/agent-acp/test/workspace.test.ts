import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage, AgentRun } from "@octave/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AcpConnector } from "../src/connector.ts";
import { providers, type Provider } from "../src/providers.ts";
import { fakeAdapter, run } from "./support.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-acp-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const workspace = { path: "/checkouts/one", gitFolders: ["/project/.git/objects", "/project/.git/worktrees/one"] };

/** What a program is started with, and what its session is told. */
async function start(change: Partial<AgentRun>) {
  const fake = fakeAdapter({ identity: "account" });
  const messages: AgentMessage[] = [];
  let started: { provider: Provider; cwd: string } | undefined;
  const connector = new AcpConnector({
    folder,
    start: (provider, cwd) => {
      started = { provider, cwd };
      return fake.adapter;
    },
    batchTime: 1,
  });
  const connection = connector.connect(run(change), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages.some(({ type }) => ["completed", "failed"].includes(type))).toBe(true));
  return { connector, connection, ...started!, session: fake.calls.find(({ method }) => method === "new")?.params as { cwd: string; configOptions: unknown[]; _meta: unknown } };
}

const codexConfig = (provider: Provider) => JSON.parse(provider.env["CODEX_CONFIG"]!) as Record<string, unknown>;

test.each([["claude-code", "auto"], ["codex", "agent"]] as const)("%s delegates Auto to native review without relaxing workspace settings", async (backendId, mode) => {
  const selection = { backendId, modelId: "small", thinkingId: null };
  const ask = await start({ workspace, selection });
  const auto = await start({ workspace: { ...workspace, autoPermissions: true }, selection });
  if (backendId === "codex") expect(auto.provider).toEqual({ ...ask.provider, mode });
  else {
    expect(auto.session._meta).toMatchObject({ claudeCode: { options: { settingSources: [], strictMcpConfig: true } } });
    expect(ask.session._meta).toMatchObject({ claudeCode: { options: {
      sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { allowWrite: workspace.gitFolders } },
      settings: { permissions: { ask: ["Bash"] } },
    } } });
  }
  expect(auto.session.configOptions).toContainEqual({ configId: "mode", type: "id", value: mode });
});

test("Claude Code works in the checkout: it may edit files there, and commands still ask", async () => {
  const { cwd, session } = await start({ workspace });
  expect(cwd).toBe(workspace.path);
  expect(session.cwd).toBe(workspace.path);
  expect(session.configOptions).toContainEqual({ configId: "mode", type: "id", value: "acceptEdits" });
  // Nothing of the person or of the repository can approve anything, or start a server.
  expect(session._meta).toMatchObject({ claudeCode: { options: { settingSources: [], strictMcpConfig: true, tools: ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "Edit", "Write", "Bash"] } } });
});

test("Codex works in the checkout, and its sandbox covers only that and what a commit needs", async () => {
  const { cwd, provider } = await start({ workspace, selection: { backendId: "codex", modelId: "small", thinkingId: null } });
  expect(cwd).toBe(workspace.path);
  expect(provider.mode).toBe("workspace-write");
  expect(codexConfig(provider)).not.toHaveProperty("web_search");
  expect(codexConfig(provider)).toEqual({ ...codexConfig(providers.codex), sandbox_workspace_write: { writable_roots: workspace.gitFolders, network_access: false, exclude_tmpdir_env_var: false, exclude_slash_tmp: false },
    projects: { [workspace.path]: { trust_level: "untrusted" } },
  });
});

test.each(["claude-code", "codex"] as const)("%s keeps to its private folder and its reading tools without a checkout", async (backendId) => {
  const { cwd, provider } = await start({ selection: { backendId, modelId: "small", thinkingId: null } });
  expect(cwd.startsWith(folder)).toBe(true);
  if (backendId === "codex") expect(codexConfig(provider)["web_search"]).toBe("cached");
  else expect(provider).toBe(providers[backendId]);
  expect(JSON.stringify(provider)).not.toMatch(/Bash|Write|writable_roots|acceptEdits|workspace-write/);
});

test("the owner of a checkout hears when the agent is really gone", async () => {
  const { connection } = await start({ workspace });
  let isGone = false;
  void connection.ended!.then(() => (isGone = true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(isGone).toBe(false);
  connection.close();
  await vi.waitFor(() => expect(isGone).toBe(true));
});

test.each([true, false])("startup waits for Standard before sending the prompt (confirmed: %s)", async (confirmed) => {
  const gate = Promise.withResolvers<boolean>();
  const fake = fakeAdapter({ identity: "account", onMode: () => gate.promise });
  const connector = new AcpConnector({ folder, start: () => fake.adapter });
  const messages: AgentMessage[] = [];
  const connection = connector.connect(run({ workspace: { ...workspace, autoPermissions: true } }), (message) => messages.push(message));
  try {
    const switched = connection.setAutoPermissions!(false);
    await vi.waitFor(() => expect(fake.calls).toContainEqual({ method: "mode", params: expect.objectContaining({ value: "acceptEdits" }) }));
    expect(fake.calls.some(({ method }) => method === "prompt")).toBe(false);
    gate.resolve(confirmed);
    expect(await switched).toBe(confirmed);
    await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining(confirmed
      ? { type: "completed" }
      : { type: "failed", code: "option-unavailable", isUnsent: true })));
    expect(fake.calls.some(({ method }) => method === "prompt")).toBe(confirmed);
  } finally {
    connection.close();
  }
});
