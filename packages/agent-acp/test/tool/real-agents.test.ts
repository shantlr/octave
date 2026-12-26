import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { methods, SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { Core, sampleCatalog, scenarios, type AgentConnector, type AgentRun, type AgentTool } from "@octave/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { startAdapter } from "../../src/adapter.ts";
import type { BackendId } from "../../src/events.ts";
import { agentCommand } from "../../src/launch.ts";
import { offering, providers } from "../../src/providers.ts";
import { connectClient } from "../../src/session.ts";
import { ToolServer } from "../../src/tool-server.ts";
import { startLocalModel } from "../mcp/local-model.ts";
import { startLocalClaudeModel } from "./local-claude-model.ts";

// The real, pinned Codex and Claude Code below their real adapters, each with an empty home. Their models are programs on this
// computer. This is what shows that a tool of Octave reaches a new and a resumed session, without a question to the person.
const input = { items: [{ message: "m-1", quote: "Keep it" }] };
type Input = (request: string) => unknown;
let home: string;
let project: string;
let model: { offered: () => Set<string | undefined>; results: () => string; stop: () => Promise<unknown> };
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "octave-tool-")));
  project = join(home, "project");
  for (const folder of ["project", ".codex"]) mkdirSync(join(home, folder));
});
afterEach(async () => {
  await model.stop();
  rmSync(home, { recursive: true, force: true });
});

async function environment(backendId: BackendId, input: Input) {
  if (backendId === "claude-code") {
    const local = await startLocalClaudeModel("mcp__octave__report_knowledge", input);
    model = local;
    // A made-up key for a made-up service. Octave itself never passes one on.
    return { HOME: home, ANTHROPIC_BASE_URL: local.url, ANTHROPIC_API_KEY: "none", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  }
  const local = await startLocalModel({ namespace: "mcp__octave", name: "report_knowledge", input });
  model = local;
  writeFileSync(join(home, ".codex", "config.toml"), `model = "none"\nmodel_provider = "local"\n[model_providers.local]\nname = "Local"\nbase_url = "${local.url}"\nwire_api = "responses"`);
  return { HOME: home };
}

async function talk(backendId: BackendId, env: Record<string, string>, { tool, prompt, resume }: { tool: AgentTool; prompt: string; resume?: string | undefined }) {
  const provider = offering(providers[backendId], tool.name);
  const adapter = startAdapter(agentCommand(provider, import.meta.url, project, env), project);
  const tools = new ToolServer(tool);
  const { app, initialize } = connectClient();
  const idle = Promise.withResolvers<void>();
  let isPrompted = false;
  const questions: unknown[] = [];
  let sessionId = resume;
  const connection = app
    .onRequest(methods.client.mcp.message, tools.handleRequest)
    .onNotification(methods.client.session.update, ({ params: { update } }) => {
      if (isPrompted && SessionUpdate.isStateUpdate(update) && update.state === "idle") idle.resolve();
    })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      questions.push(params);
      return { outcome: { outcome: "cancelled" as const } };
    })
    .connect(adapter.stream);
  try {
    const { capabilities } = await initialize(connection.agent);
    expect(capabilities?.session?.mcp?.acp).toBeTruthy();
    const settings = {
      cwd: project,
      configOptions: [{ configId: provider.options.mode, type: "id" as const, value: provider.mode }],
      ...(provider.sessionMeta && { _meta: provider.sessionMeta }),
      mcpServers: [tools.register(connection.agent, () => sessionId)],
    };
    if (resume === undefined) {
      ({ sessionId } = await connection.agent.request(methods.agent.session.new, settings));
      await connection.agent.request(methods.agent.session.setTitle, { sessionId, title: "Test" });
    } else await connection.agent.request(methods.agent.session.resume, { ...settings, sessionId: resume });
    isPrompted = true;
    await connection.agent.request(methods.agent.session.prompt, { sessionId: sessionId!, prompt: [{ type: "text", text: prompt }] });
    await idle.promise;
    return { sessionId: sessionId!, questions };
  } finally {
    connection.close();
    await adapter.stop();
  }
}

test.each(["codex", "claude-code"] as const)("%s calls the tool in a new and in a resumed session, without asking", async (backendId) => {
  const env = await environment(backendId, () => input);
  const calls: unknown[] = [];
  let offered = 0;
  const tool: AgentTool = {
    name: "report_knowledge", title: "Report", description: "Reports what the person settled",
    inputSchema: { type: "object", properties: { items: { type: "array", items: { type: "object" } } }, required: ["items"] },
    onOffered: () => (offered += 1),
    call: (value) => (calls.push(value), { text: "Received 1", isError: false }),
  };
  const first = await talk(backendId, env, { tool, prompt: "Hello" });
  expect(first).toMatchObject({ questions: [] });
  expect(calls).toEqual([input]);
  expect(offered).toBeGreaterThan(0);
  expect(model.results()).toContain("Received 1");
  const second = await talk(backendId, env, { tool, prompt: "Hello", resume: first.sessionId });
  expect(second).toMatchObject({ sessionId: first.sessionId, questions: [] });
  expect(calls).toEqual([input, input]);
}, 60_000);

test.each(["codex", "claude-code"] as const)("what %s reports is in SQLite after a restart, from a new and from a resumed session", async (backendId) => {
  const rules = ["History belongs below the navigation", "Projects keep a stable order"];
  const env = await environment(backendId, (request) => {
    const refs = [...request.matchAll(/has the reference (m-[0-9a-f]{10})/g)].map(([, ref]) => ref!);
    const rule = rules[new Set(refs).size - 1]!;
    return { items: [{ message: refs.at(-1), quote: rule, kind: "decision", status: "settled", topic: rule.split(" ")[0], statement: rule }] };
  });
  const connect: AgentConnector["connect"] = (run: AgentRun, onMessage) => {
    void talk(backendId, env, { tool: run.tool!, prompt: run.prompt, resume: run.session.providerSessionId ?? undefined }).then(({ sessionId }) => {
      onMessage({ type: "session", sequence: 1, providerSessionId: sessionId, effective: null });
      onMessage({ type: "text", sequence: 2, text: "Done" });
      onMessage({ type: "completed", sequence: 3 });
    });
    return { answer() {}, cancel() {}, close() {} };
  };
  const open = () => {
    const { submission: _, ...scenario } = scenarios["busy-workspace"];
    const available = { ...sampleCatalog.backends[0]!, id: backendId };
    return new Core({ databasePath: join(home, "octave.db"), scenario, record: () => {}, onEvent: () => {}, memory: { capture: true }, agent: { catalog: { backends: [available] }, onCatalogChange() {}, restoreCatalog() {}, refreshCatalog() {}, offersTool: () => true, connect } });
  };
  const { discussions } = scenarios["busy-workspace"];
  const discussionId = discussions[0]!.id;
  const core = open();
  for (const [index, text] of rules.entries()) {
    expect(core.handle({ type: "message.submit", discussionId, submissionId: `message-${index}`, text, selection: { backendId, modelId: null, thinkingId: null } })).toMatchObject({ status: "accepted" });
    await vi.waitFor(() => expect(core.handle({ type: "workspace.get" }).runs.find(({ submissionId }) => submissionId === `message-${index}`)?.status).toBe("completed"), 30_000);
  }
  core.close();
  const again = open();
  expect(again.knowledge.read(discussionId, null).candidates.map(({ text }) => text).sort()).toEqual(rules);
  expect(again.memoryStatus(discussionId)).toMatchObject({ gaps: [], tool: { connections: 2, offered: 2, calls: 2 } });
  again.close();
}, 90_000);
