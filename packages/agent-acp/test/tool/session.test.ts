import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { methods, type AgentContext } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { AgentMessage, AgentTool } from "@octave/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AcpConnector } from "../../src/connector.ts";
import { instructions, promptBlocks, squashTool } from "../../src/instructions.ts";
import { leadReminder, leadSkill } from "../../src/lead-skill.ts";
import { splittingRule } from "@octave/contracts";
import { fakeAdapter, run, type FakeBehavior } from "../support.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "octave-tool-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const calls: unknown[] = [];
let offered = 0;
const tool: AgentTool = { name: "report", title: "Report", description: "Reports", inputSchema: { type: "object" }, onOffered: () => (offered += 1), call: (input) => (calls.push(input), { text: "Received", isError: false }) };
beforeEach(() => {
  calls.length = 0;
  offered = 0;
});

async function play(behavior: FakeBehavior, change: Parameters<typeof run>[0] = {}, isolated = false) {
  const fake = fakeAdapter({ identity: "account", ...behavior });
  const connector = new AcpConnector({ folder, start: () => fake.adapter, batchTime: 5 });
  const types: string[] = [];
  const connection = connector[isolated ? "connectIsolated" : "connect"](run({ tool, ...change }), ({ type }) => types.push(type));
  await vi.waitFor(() => expect(types.at(-1)).toMatch(/completed|failed/), 3000);
  connection.close();
  await connector.closeAll();
  return { ...fake, opened: fake.calls.find(({ method }) => method === "new" || method === "resume")!.params as { mcpServers?: { type: string; name: string; serverId: string }[]; _meta?: unknown } };
}

const ask = (client: AgentContext, serverId: string, method: string, params: object, sessionId?: string) =>
  client.request(methods.client.mcp.message, { serverId, requestId: `${method}-${Math.random()}`, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } }, ...(sessionId && { sessionId }) } as never) as Promise<unknown>;

test.each([["a new", null, "new"], ["a resumed", "session-1", "resume"]])("%s session gets the tool, which only its own turn can use", async (_, providerSessionId, method) => {
  const outcomes: Record<string, unknown> = {};
  let serverId = "";
  const fake = fakeAdapter({
    identity: "account",
    carriesTools: true,
    onPrompt: async ({ client, say }) => {
      serverId = (fake.calls.find((call) => call.method === method)!.params as { mcpServers: { serverId: string }[] }).mcpServers[0]!.serverId;
      const input = { name: "report", arguments: { items: [] } };
      outcomes["list"] = await ask(client, serverId, "tools/list", {});
      outcomes["history"] = await ask(client, serverId, "tools/call", { name: "search_sessions", arguments: {} }, "session-1");
      outcomes["own"] = await ask(client, serverId, "tools/call", input, "session-1");
      for (const [name, request] of Object.entries({
        "another session": () => ask(client, serverId, "tools/call", input, "session-2"),
        "no session": () => ask(client, serverId, "tools/call", input),
        "another tool": () => ask(client, serverId, "tools/call", { ...input, name: "bash" }, "session-1"),
        "another server": () => ask(client, "octave:other", "tools/call", input, "session-1"),
        "another method": () => ask(client, serverId, "resources/list", {}, "session-1"),
      })) outcomes[name] = await request().then((result) => JSON.stringify(result).includes(`"error"`) ? "refused" : "allowed", () => "refused");
      await say("Done");
    },
  });
  const connector = new AcpConnector({ folder, start: () => fake.adapter, batchTime: 5 });
  const types: string[] = [];
  const history = { ...tool, name: "search_sessions", readOnly: true, onOffered() {}, call: () => ({ text: "Match", isError: false }) };
  const connection = connector.connect(run({ tool, historyTools: [history], session: { id: "row", providerSessionId } }), ({ type }) => types.push(type));
  await vi.waitFor(() => expect(types).toContain("completed"), 3000);
  connection.close();
  await connector.closeAll();
  expect(JSON.stringify(outcomes["list"])).toContain(`"report"`);
  expect(JSON.stringify(outcomes["list"])).toContain('"readOnlyHint":true');
  expect(JSON.stringify(outcomes["history"])).toContain("Match");
  expect(JSON.stringify(outcomes["own"])).toContain("Received");
  expect(outcomes).toMatchObject({ "another session": "refused", "no session": "refused", "another tool": "refused", "another server": "refused", "another method": "refused" });
  expect(calls).toEqual([{ items: [] }]);
  expect(offered).toBe(1);
});

test("an adapter that cannot carry it, a run without it and an isolated request get no tool", async () => {
  expect((await play({})).opened.mcpServers).toBeUndefined();
  expect((await play({ carriesTools: true }, { tool: undefined } as never)).opened.mcpServers).toBeUndefined();
  expect((await play({ carriesTools: true }, {}, true)).opened.mcpServers).toBeUndefined();
  expect(offered).toBe(0);
});

test("the skill and the reminder of each message split work by the same rule", () => {
  const reminder = promptBlocks("Hello", undefined, true).map(({ text }) => text).join("\n");
  for (const words of [instructions.brainstorm, reminder]) {
    expect(words.split(splittingRule)).toHaveLength(2);
    expect(words).not.toMatch(/independently deliverable|independent deliverables/);
  }
  // Codex defers the tool. Without this, it only wrote that it had saved several briefs.
  expect(reminder).toContain("The tool can be deferred");
});

test("discussions are led by the agent, and an implementation is not", () => {
  const reminder = promptBlocks("Hello", undefined, true).map(({ text }) => text).join("\n");
  expect(instructions.brainstorm).toContain(leadSkill);
  // The last words, because small models forget what stands further up.
  expect(reminder.endsWith(leadReminder)).toBe(true);
  for (const words of [instructions.brainstorm, reminder]) expect(words).not.toMatch(/Omit (this line|the block) for finished answers/);
  expect(instructions.discussion).toContain("End every reply with");
  expect(instructions.implementation).not.toContain("Lead skill");
  expect(promptBlocks("Hello")).toEqual([{ type: "text", text: "Hello" }]);
});

test("both agents are reminded of the message for a squash, only where they can save one", async () => {
  const squash = { ...tool, name: squashTool };
  const promptOf = async (backendId: string, historyTools: AgentTool[]) => {
    const { calls: sent } = await play({ carriesTools: true }, { historyTools, selection: { backendId, modelId: "small", thinkingId: null } });
    return JSON.stringify(sent.find(({ method }) => method === "prompt")!.params);
  };
  for (const backendId of ["claude-code", "codex"]) {
    expect(await promptOf(backendId, [squash])).toContain(`call the tool ${squashTool}`);
    expect(await promptOf(backendId, [])).not.toContain(squashTool);
  }
});

/** Every list that a run told, in order, as names and gaps. */
async function inventories(play: FakeBehavior | ((serverId: () => string) => FakeBehavior), change: Parameters<typeof run>[0] = {}, connect: "connect" | "connectIsolated" | "connectDraft" = "connect") {
  const serverId = () => (fake.calls.find(({ method }) => method === "new")!.params as { mcpServers: { serverId: string }[] }).mcpServers[0]!.serverId;
  const fake: ReturnType<typeof fakeAdapter> = fakeAdapter({ identity: "account", ...(typeof play === "function" ? play(serverId) : play) });
  const connector = new AcpConnector({ folder, start: () => fake.adapter, batchTime: 5 });
  const messages: AgentMessage[] = [];
  const connection = connector[connect](run(change), (message) => messages.push(message));
  await vi.waitFor(() => expect(messages.at(-1)?.type).toMatch(/completed|failed/), 3000);
  connection.close();
  await connector.closeAll();
  const told = messages.flatMap((message) => (message.type === "inventory" ? [message.inventory] : []));
  const short = (list: (typeof told)[number]["tools"]) => ({ items: list.items.map(({ name }) => name), gaps: list.gaps });
  return { told: told.map(({ tools, skills }) => ({ tools: short(tools), skills: short(skills) })), messages };
}
const codexRun = { selection: { backendId: "codex", modelId: "small", thinkingId: null }, tool };

test("a session tells what it has, and again only when that changes", async () => {
  const { told, messages } = await inventories((serverId) => ({
    carriesTools: true,
    commands: ["status"],
    onPrompt: async ({ client, update, say }) => {
      const commands = (names: string[]) => update({ sessionUpdate: "available_commands_update", availableCommands: names.map((name) => ({ type: "command" as const, name, description: "" })) });
      await ask(client, serverId(), "tools/list", {});
      await ask(client, serverId(), "tools/list", {});
      await commands(["status"]);
      await commands(["status", "$tidy"]);
      await say("Done");
    },
  }), codexRun);
  expect(told).toEqual([
    { tools: { items: [], gaps: ["built-in-unreported", "octave-tools-unloaded"] }, skills: { items: [], gaps: [] } },
    { tools: { items: ["report"], gaps: ["built-in-unreported"] }, skills: { items: [], gaps: [] } },
    { tools: { items: ["report"], gaps: ["built-in-unreported"] }, skills: { items: [], gaps: ["skills-unconfirmed"] } },
  ]);
  expect(messages.map((message) => "sequence" in message && message.sequence)).toEqual(messages.map((_, index) => index + 1));
});

test("each role is told about the skills in its own instructions, and an adapter that carries no tools has none of Octave", async () => {
  const names = async (change: Parameters<typeof run>[0]) => (await inventories({ commands: [] }, { ...codexRun, ...change })).told;
  const without = { items: [], gaps: ["built-in-unreported", "octave-tools-unloaded"] };
  expect(await names({ brainstormFolder: folder })).toEqual([{ tools: without, skills: { items: ["Understanding", "Lead", "Brief", "Studio", "Quick Replies"], gaps: [] } }]);
  expect(await names({ workspace: { path: folder, gitFolders: [] } })).toEqual([{ tools: without, skills: { items: [], gaps: [] } }]);
});

test("a draft and an isolated request say nothing, because no discussion goes on with them", async () => {
  expect((await inventories({}, { selection: { backendId: "claude-code", modelId: "small", thinkingId: null } }, "connectIsolated")).told).toEqual([]);
  expect((await inventories({ onPrompt: ({ say }) => say("{}") }, { selection: { backendId: "claude-code", modelId: "small", thinkingId: null } }, "connectDraft")).told).toEqual([]);
});
