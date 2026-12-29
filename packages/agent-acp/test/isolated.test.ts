import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { methods, SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { readProposal } from "../../core/src/brief/proposal.ts";
import { ScriptedAgent, type AgentMessage } from "@octave/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installedAdapter, startAdapter } from "../src/adapter.ts";
import { AcpConnector } from "../src/connector.ts";
import { replayConnector } from "../src/demo.ts";
import { isolated, providers, type Provider } from "../src/providers.ts";
import { RoutedConnector } from "../src/routed.ts";
import { connectClient } from "../src/account.ts";
import { fakeAdapter, run, textOf } from "./support.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-isolated-")));
});
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

/** What a request to a model carries. */
interface ModelRequest {
  model: string;
  tools?: { name: string }[];
  system: unknown;
  messages: { content: unknown }[];
}

/** Answers as the API of Claude does. It is on this computer, and there is no key and no account. */
async function startModel() {
  const requests: ModelRequest[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (piece) => (body += String(piece)));
    request.on("end", () => {
      if (!request.url!.startsWith("/v1/messages") || request.url!.includes("count_tokens")) return void response.writeHead(404).end("{}");
      const sent = JSON.parse(body) as ModelRequest;
      requests.push(sent);
      const events = [
        { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: sent.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ];
      response.writeHead(200, { "content-type": "text/event-stream" }).end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stop = () => new Promise((resolve) => (server.close(resolve), server.closeAllConnections()));
  return { requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop };
}

/** One message to the real Claude Code, with a home of its own. */
async function ask({ packageName, sessionMeta }: Provider, url: string) {
  const command = installedAdapter(packageName, import.meta.url);
  const adapter = startAdapter({ ...command, env: { ...command.env, HOME: folder, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "sk-ant-none", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }, folder);
  const { app, initialize } = connectClient();
  const idle = Promise.withResolvers<void>();
  const connection = app
    .onNotification(methods.client.session.update, ({ params: { update } }) => {
      if (SessionUpdate.isStateUpdate(update) && update.state === "idle") idle.resolve();
    })
    .connect(adapter.stream);
  try {
    await initialize(connection.agent);
    const { sessionId } = await connection.agent.request(methods.agent.session.new, { cwd: folder, configOptions: [], ...(sessionMeta && { _meta: sessionMeta }) });
    await connection.agent.request(methods.agent.session.setTitle, { sessionId, title: "Draft" });
    await connection.agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: "text", text: "The whole request" }] });
    await idle.promise;
  } finally {
    connection.close();
    await adapter.stop();
  }
}

test("the real Claude Code offers its model no tool for isolated work, asks once and keeps nothing", { timeout: 40_000 }, async () => {
  const model = await startModel();
  const sessions = join(folder, ".claude", "projects");
  try {
    await ask(isolated(providers["claude-code"])!, model.url);
    expect(model.requests).toHaveLength(1);
    const [request] = model.requests;
    expect(request!.tools ?? []).toEqual([]);
    expect(JSON.stringify(request!.messages)).toContain("The whole request");
    expect(JSON.stringify(request!.system)).toContain("structured brief");
    expect(existsSync(sessions) ? readdirSync(sessions, { recursive: true }) : []).toEqual([]);

    // The settings of a discussion do offer some, so the check above can fail.
    model.requests.length = 0;
    await ask(providers["claude-code"], model.url);
    const names = model.requests[0]!.tools!.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(["Read", "Agent", "WebSearch"]));
    for (const name of ["Write", "Edit", "Bash"]) expect(names).not.toContain(name);
  } finally {
    await model.stop();
  }
});

test("an isolated request has its own session and folder, and sends its text once", async () => {
  const fakes = [fakeAdapter({ identity: "account", onPrompt: () => "open" }), fakeAdapter({ identity: "account", onPrompt: ({ say }) => say("{}") })];
  const folders: string[] = [];
  let next = 0;
  const connector = new AcpConnector({ folder: join(folder, "agents"), start: (_, cwd) => (folders.push(cwd), fakes[next++]!.adapter), batchTime: 1 });
  const planning = connector.connect(run(), () => {});
  await vi.waitFor(() => expect(fakes[0]!.prompts()).toBe(1));

  const messages: AgentMessage[] = [];
  const draft = connector.connectIsolated(run({ runId: "draft-1", submissionId: "draft-1", prompt: "Records" }), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "completed" }));
  expect(textOf(messages)).toBe("{}");
  const { calls } = fakes[1]!;
  expect(calls.map(({ method }) => method)).toEqual(["initialize", "new", "title", "prompt"]);
  expect(calls[1]!.params).toMatchObject({ _meta: { claudeCode: { options: { tools: [], persistSession: false, maxTurns: 1, settingSources: [], strictMcpConfig: true } } } });
  expect(calls[3]!.params).toMatchObject({ prompt: [{ type: "text", text: "Records" }] });
  expect(folders[1]).not.toBe(folders[0]);
  expect(readdirSync(folders[1]!)).toEqual([]);
  draft.close();
  await vi.waitFor(() => expect(existsSync(folders[1]!)).toBe(false));
  // The agent that plans never heard of it.
  expect(fakes[0]!.calls.map(({ method }) => method)).toEqual(["initialize", "new", "title", "prompt"]);
  planning.close();
  await connector.closeAll();
});

test.each([
  ["an API key", { identity: "api_key" }, "billing-unclear"],
  ["a plan that is used up", { identity: "account", pools: [{ poolId: "plan", state: "exhausted" }] }, "usage-limit"],
])("%s sends nothing, and nothing takes its place", async (_, behavior, code) => {
  const fake = fakeAdapter(behavior);
  let starts = 0;
  const messages: AgentMessage[] = [];
  const connector = new AcpConnector({ folder, start: () => ((starts += 1), fake.adapter) });
  connector.connectIsolated(run(), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "failed", code }));
  expect([fake.prompts(), starts]).toEqual([0, 1]);
  await connector.closeAll();
});

test("Codex is never started for tool-free background work", () => {
  let starts = 0;
  const live = new AcpConnector({ folder, start: () => ((starts += 1), fakeAdapter().adapter) });
  const routed = new RoutedConnector(new ScriptedAgent({ script: () => [] }), live);
  expect(["claude-code", "codex", "sample", "sample-plain", "gone"].map((id) => routed.canIsolate(id))).toEqual([true, false, true, false, false]);
  expect(() => routed.connectIsolated(run({ selection: { backendId: "codex", modelId: null, thinkingId: null } }), () => {})).toThrow();
  expect(starts).toBe(0);
});

test("the recorded draft of the real Claude Code plays without a model, and Codex has none", async () => {
  const connector = replayConnector(join(import.meta.dirname, "..", "recordings"), { folder, batchTime: 1 }, 0);
  expect(["claude-code", "codex"].map((id) => connector.canIsolate(id))).toEqual([true, false]);
  const messages: AgentMessage[] = [];
  connector.connectIsolated(run({ prompt: "Any records", selection: { backendId: "claude-code", modelId: "haiku", thinkingId: null } }), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "completed" }));
  expect(messages.find(({ type }) => type === "usage")).toMatchObject({ usage: { totalTokens: 2832, leftOut: null } });
  const labels = ["m1", "m2", "m3", "m4", "m5", "m6", "d1"];
  const input = { sources: labels.map((label) => ({ label, kind: "message" as const, id: label, role: null, text: "", omittedCharacters: 0 })), omitted: { messages: 0, characters: 0, unfinishedMessages: 0, withheldMessages: 0 } };
  expect(readProposal(textOf(messages), input)).toMatchObject({ status: "ready", droppedItems: 0, proposal: { ruledOut: [{ text: expect.stringContaining("live chart") }], parked: [{ text: "Exporting the event list." }] } });
  await connector.closeAll();
});
