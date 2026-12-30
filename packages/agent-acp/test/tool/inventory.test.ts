import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { methods, SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { AgentTool } from "@octave/core";
import { expect, test } from "vitest";
import { connectClient } from "../../src/account.ts";
import { startAdapter } from "../../src/adapter.ts";
import type { BackendId } from "../../src/events.ts";
import { suppliedSkills, systemPrompt } from "../../src/instructions.ts";
import { takeInventory } from "../../src/inventory.ts";
import { agentCommand } from "../../src/launch.ts";
import { brainstorming, offering, providers, researching, writing } from "../../src/providers.ts";
import { ToolServer } from "../../src/tool-server.ts";
import { startLocalModel } from "../mcp/local-model.ts";
import { startLocalClaudeModel } from "./local-claude-model.ts";

type Role = "brainstorm" | "implementation";

const tool: AgentTool = {
  name: "search_sessions", title: "Search sessions", description: "Finds sessions.", readOnly: true,
  inputSchema: { type: "object", properties: {} }, onOffered() {}, call: () => ({ text: "Nothing", isError: false }),
};

function addSkill(folder: string, name: string) {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, "SKILL.md"), `---\nname: ${name}\ndescription: About ${name}\n---\nDo it.`);
  return join(folder, name);
}

/** Opens a session of the real, pinned agent as Octave does, and returns the inventory beside what its model was sent. */
async function open(backendId: BackendId, role: Role) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "octave-inventory-")));
  const project = join(home, "project");
  mkdirSync(join(project, ".git"), { recursive: true });
  addSkill(join(home, ".codex", "skills"), "sample-usable");
  const off = addSkill(join(home, ".codex", "skills"), "sample-off");
  const manual = addSkill(join(home, ".codex", "skills"), "sample-manual");
  mkdirSync(join(manual, "agents"));
  writeFileSync(join(manual, "agents", "openai.yaml"), "policy:\n  allow_implicit_invocation: false\n");
  addSkill(join(home, ".claude", "skills"), "sample-claude");
  addSkill(join(project, ".claude", "skills"), "sample-project");

  const model = backendId === "codex" ? await startLocalModel() : await startLocalClaudeModel("none", () => ({}));
  if (backendId === "codex") writeFileSync(join(home, ".codex", "config.toml"), `model = "none"\nmodel_provider = "local"\n[model_providers.local]\nname = "Local"\nbase_url = "${model.url}"\nwire_api = "responses"\n[[skills.config]]\npath = "${join(off, "SKILL.md")}"\nenabled = false\n`);
  // A made-up key for a made-up service.
  const env = { HOME: home, ...(backendId === "claude-code" && { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "none", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }) };
  const base = role === "brainstorm" ? researching(brainstorming(providers[backendId], project)) : writing(providers[backendId], { path: project, gitFolders: [] });
  const provider = offering(base, tool.name);
  const adapter = startAdapter(await agentCommand(provider, import.meta.url, project, env), project);
  const server = new ToolServer(tool);
  let hasLoadedTools = false;
  server.onListed = () => (hasLoadedTools = true);
  const { app, initialize } = connectClient();
  const idle = Promise.withResolvers<void>();
  let isPrompted = false;
  let sessionId: string | undefined;
  const connection = app
    .onRequest(methods.client.mcp.message, server.handleRequest)
    .onRequest(methods.client.session.requestPermission, () => ({ outcome: { outcome: "cancelled" as const } }))
    .onNotification(methods.client.session.update, ({ params: { update } }) => {
      if (isPrompted && SessionUpdate.isStateUpdate(update) && update.state === "idle") idle.resolve();
    })
    .connect(adapter.stream);
  try {
    await initialize(connection.agent);
    const created = await connection.agent.request(methods.agent.session.new, {
      cwd: project, systemPrompt: systemPrompt(role),
      configOptions: [{ configId: provider.options.mode, type: "id" as const, value: provider.mode }],
      ...(provider.sessionMeta && { _meta: provider.sessionMeta }),
      mcpServers: [server.register(connection.agent, () => sessionId)],
    });
    ({ sessionId } = created);
    isPrompted = true;
    await connection.agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: "text", text: "Hello" }] });
    await idle.promise;
    // The agent can ask for the tools only after its session is open. Octave reports the inventory again then.
    const inventory = takeInventory({ provider, skills: suppliedSkills[role], tools: [tool], hasLoadedTools, commands: created.availableCommands });
    const sent = model.requests.map((request) => JSON.stringify(request)).find((request) => request.includes("Hello"))!;
    return { inventory, sent, commands: created.availableCommands!.map(({ name }) => name), offered: [...model.offered()] };
  } finally {
    connection.close();
    await adapter.stop();
    await model.stop();
    rmSync(home, { recursive: true, force: true });
  }
}

const namesOf = (items: { name: string }[]) => items.map(({ name }) => name);
/** As it stands inside of the JSON of a request. */
const quoted = (text: string) => JSON.stringify(text).slice(1, -1);

for (const role of ["brainstorm", "implementation"] as const) {
  test.concurrent(`Claude Code gets the tools of the inventory and no others in ${role}, and no skills besides those of Octave`, async () => {
    const { inventory, sent, commands, offered } = await open("claude-code", role);
    const listed = inventory.tools.items.map(({ name, source }) => (source === "octave" ? `mcp__octave__${name}` : name));
    // Claude Code adds this one for itself, and it does nothing.
    expect(offered.filter((name) => name !== "DeferredToolPlaceholder").sort()).toEqual(listed.sort());
    expect(namesOf(inventory.tools.items).includes("Agent")).toBe(role === "brainstorm");
    expect(inventory.tools.gaps).toEqual(["built-in-configured"]);
    // It lists skills as commands, but nothing in the session can load one.
    expect(commands).toContain("verify");
    expect(offered).not.toContain("Skill");
    expect(sent).not.toContain("sample-claude");
    expect(sent).not.toContain("sample-project");
    expect(inventory.skills).toEqual({ items: suppliedSkills[role].map(({ name, description }) => ({ name, description, source: "octave" })), gaps: [] });
    for (const { text } of suppliedSkills[role]) expect(sent).toContain(quoted(text));
  });

  test.concurrent(`Codex keeps its own tools and the state of its skills to itself in ${role}, and the inventory says so`, async () => {
    const { inventory, sent, commands, offered } = await open("codex", role);
    expect(inventory.tools).toEqual({ items: [{ name: tool.name, title: tool.title, description: tool.description, source: "octave" }], gaps: ["built-in-unreported"] });
    expect(offered).toContain("exec_command");
    // The commands do not tell a skill that the model knows from one that it does not.
    expect(commands).toEqual(expect.arrayContaining(["$sample-usable", "$sample-off", "$sample-manual"]));
    expect(sent).toContain("sample-usable");
    expect(sent).not.toContain("sample-off");
    expect(sent).not.toContain("sample-manual");
    expect(inventory.skills).toEqual({ items: suppliedSkills[role].map(({ name, description }) => ({ name, description, source: "octave" })), gaps: ["skills-unconfirmed"] });
    for (const { text } of suppliedSkills[role]) expect(sent).toContain(quoted(text));
  });
}

test("a missing answer is no empty list", () => {
  const evidence = { provider: providers.codex, skills: [], tools: [tool], hasLoadedTools: false };
  expect(takeInventory({ ...evidence, commands: undefined })).toEqual({
    tools: { items: [], gaps: ["built-in-unreported", "octave-tools-unloaded"] },
    skills: { items: [], gaps: ["skills-unreported"] },
  });
  // Codex answered, and named no skill.
  expect(takeInventory({ ...evidence, commands: [{ name: "status" }] }).skills).toEqual({ items: [], gaps: [] });
});

test("Claude Code with its tool for skills could have more of them than anyone knows", () => {
  const provider = { ...providers["claude-code"], sessionMeta: { claudeCode: { options: { tools: ["Read", "Skill"] } } } };
  expect(takeInventory({ provider, skills: [], tools: [], hasLoadedTools: false, commands: [] })).toMatchObject({ tools: { gaps: ["built-in-configured"] }, skills: { gaps: ["skills-unconfirmed"] } });
});
