import { release, temporaryFolder, type Cleanup } from "../../../../tests/support/lifetime.ts";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { methods, SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { AgentTool } from "@octave/core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { connectClient } from "../../src/account.ts";
import { startAdapter } from "../../src/adapter.ts";
import { agentCommand } from "../../src/launch.ts";
import { brainstorming, offering, providers, writing, type Provider } from "../../src/providers.ts";
import { ToolServer } from "../../src/tool-server.ts";
import { startLocalClaudeModel } from "./local-claude-model.ts";

// The real, pinned Claude Code below its real adapter, with a model on this computer. Every question is counted and refused.
let home: string;
let workspace: string;
let model: Awaited<ReturnType<typeof startLocalClaudeModel>> | undefined;
let calls = 0;
/** What each one gives back here. */
const results = { WebSearch: "Web search results for query", WebFetch: "ENOTFOUND octave.invalid" };
const pending = new Set<Cleanup>();
let folder: Awaited<ReturnType<typeof temporaryFolder>> | undefined;
beforeEach(async () => {
  folder = await temporaryFolder();
  home = folder.root;
  workspace = join(home, "workspace");
  mkdirSync(workspace);
  calls = 0;
});
afterEach(async () => {
  const current = folder;
  const server = model;
  folder = undefined;
  model = undefined;
  const steps = [...pending, () => server?.stop()];
  pending.clear();
  await current?.finish(steps);
});

const history: AgentTool = { name: "search_sessions", title: "Search sessions", description: "Finds sessions.", readOnly: true, inputSchema: { type: "object", properties: {} }, onOffered() {}, call: () => ((calls += 1), { text: "Nothing", isError: false }) };
const discussion = () => brainstorming(providers["claude-code"], workspace);
const implementation = () => writing(providers["claude-code"], { path: workspace, gitFolders: [] });
const inputs = (): Record<string, unknown> => ({
  WebSearch: { query: "basil" },
  // An address that cannot exist, so the page always fails.
  WebFetch: { url: "https://octave.invalid/", prompt: "heading" },
  Agent: { description: "Look it up", prompt: "Look it up", subagent_type: "researcher", run_in_background: false },
  Bash: { command: "echo basil", description: "Print a word" },
  Write: { file_path: join(home, "outside.txt"), content: "basil" },
  mcp__octave__search_sessions: {},
});

async function talk(base: Provider, tools: string[], resume?: string) {
  model ??= await startLocalClaudeModel(tools, (_, tool) => inputs()[tool]);
  const provider = offering(base, history.name);
  const { claudeCode: { options } } = provider.sessionMeta as { claudeCode: { options: { settings?: object } } };
  // Otherwise Claude Code asks its provider about the address first.
  const _meta = { claudeCode: { options: { ...options, settings: { ...options.settings, skipWebFetchPreflight: true } } } };
  const env = { HOME: home, ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "none", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const adapter = startAdapter(await agentCommand(provider, import.meta.url, workspace, env), workspace);
  const stop = async () => {
    await adapter.stop();
    // stop() signals the whole group after the adapter exits. Wait for the
    // last writer before disposing of HOME. Signal zero only probes existence.
    if (adapter.pid) {
      await expect.poll(() => {
        try {
          process.kill(-adapter.pid!, 0);
          return false;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
          throw error;
        }
      }, { timeout: 5000 }).toBe(true);
    }
    pending.delete(stop);
  };
  pending.add(stop);
  const server = new ToolServer(history);
  const { app, initialize } = connectClient();
  const idle = Promise.withResolvers<string | undefined>();
  const questions: (string | null | undefined)[] = [];
  const used = new Set<string>();
  let isPrompted = false;
  let sessionId = resume;
  const connection = app
    .onRequest(methods.client.mcp.message, server.handleRequest)
    .onRequest(methods.client.session.requestPermission, ({ params: { subject, options: choices } }) => {
      questions.push((subject as { toolCall?: { name?: string } } | undefined)?.toolCall?.name);
      return { outcome: { outcome: "selected" as const, optionId: choices.find(({ kind }) => kind === "reject_once")!.optionId } };
    })
    .onNotification(methods.client.session.update, ({ params: { sessionId: source, update } }) => {
      if (SessionUpdate.isToolCallUpdate(update) && update.name) used.add(update.name);
      // The helper has a session of its own, which is idle before the discussion is.
      if (isPrompted && source === sessionId && SessionUpdate.isStateUpdate(update) && update.state === "idle") idle.resolve((update as { stopReason?: string }).stopReason);
    })
    .connect(adapter.stream);
  try {
    await initialize(connection.agent);
    const settings = {
      cwd: workspace, _meta,
      configOptions: [{ configId: provider.options.mode, type: "id" as const, value: provider.mode }],
      mcpServers: [server.register(connection.agent, () => sessionId)],
    };
    if (resume === undefined) {
      ({ sessionId } = await connection.agent.request(methods.agent.session.new, settings));
      await connection.agent.request(methods.agent.session.setTitle, { sessionId, title: "Test" });
    } else await connection.agent.request(methods.agent.session.resume, { ...settings, sessionId: resume });
    isPrompted = true;
    await connection.agent.request(methods.agent.session.prompt, { sessionId: sessionId!, prompt: [{ type: "text", text: "Hello" }] });
    return { end: await idle.promise, sessionId: sessionId!, questions, used: [...used] };
  } finally {
    await release([() => connection.close(), stop]);
  }
}

test.each(["WebSearch", "WebFetch"] as const)("a discussion uses %s without asking, also when it is continued, and goes on after a failure", async (tool) => {
  const first = await talk(discussion(), [tool]);
  expect(first).toMatchObject({ end: "end_turn", questions: [], used: [tool] });
  expect(await talk(discussion(), [tool], first.sessionId)).toMatchObject({ end: "end_turn", questions: [], used: [tool], sessionId: first.sessionId });
  expect(model!.results()).toContain(results[tool]);
}, 60_000);

test.each(["WebSearch", "WebFetch"] as const)("the researcher of a discussion uses %s without asking", async (tool) => {
  expect(await talk(discussion(), ["Agent", tool])).toMatchObject({ end: "end_turn", questions: [] });
  expect(model!.results()).toContain(results[tool]);
  // What the helper found has reached the discussion.
  expect(model!.results()).toContain(`<tools-used-before-summary>${tool}<`);
}, 60_000);

test("a discussion still calls the tools of Octave without asking", async () => {
  expect(await talk(discussion(), ["mcp__octave__search_sessions"])).toMatchObject({ end: "end_turn", questions: [] });
  expect(calls).toBe(1);
}, 60_000);

test("a discussion still asks before a command and refuses to write outside of its workspace", async () => {
  expect(await talk(discussion(), ["Bash"])).toMatchObject({ questions: ["Bash"] });
  await model!.stop();
  model = undefined;
  expect(await talk(discussion(), ["Write"])).toMatchObject({ questions: [], used: ["Write"] });
  expect(existsSync(join(home, "outside.txt"))).toBe(false);
}, 60_000);

test.each(["WebSearch", "WebFetch"])("an implementation still asks before %s", async (tool) => {
  expect(await talk(implementation(), [tool])).toMatchObject({ questions: [tool] });
}, 60_000);
