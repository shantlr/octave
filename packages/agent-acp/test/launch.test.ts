import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { methods, SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installedAdapter, startAdapter, type AdapterCommand } from "../src/adapter.ts";
import { promptBlocks, systemPrompt } from "../src/instructions.ts";
import { agentCommand } from "../src/launch.ts";
import { providers } from "../src/providers.ts";
import { connectClient } from "../src/session.ts";
import { startLocalModel } from "./mcp/local-model.ts";

// The real Codex, with a home of its own. Nobody is signed in there, and the model is a program on this computer.
const { codex } = providers;
const notesServer = fileURLToPath(new URL("mcp/notes-server.ts", import.meta.url));
let home: string;
let project: string;
let log: string;
let model: Awaited<ReturnType<typeof startLocalModel>>;
beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "octave-launch-")));
  project = join(home, "project");
  log = join(home, "log");
  for (const folder of [".codex", "project/.codex"]) mkdirSync(join(home, folder), { recursive: true });
  model = await startLocalModel();
});
afterEach(async () => {
  await model.stop();
  rmSync(home, { recursive: true, force: true });
});

const personal = (...parts: string[]) =>
  writeFileSync(join(home, ".codex", "config.toml"), [`model = "none"\nmodel_provider = "local"\n[model_providers.local]\nname = "Local"\nbase_url = "${model.url}"\nwire_api = "responses"`, ...parts].join("\n"));
const server = (name = "notes") => `[mcp_servers."${name}"]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([notesServer, log, name])}`;
const steps = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

const octave = () => agentCommand(codex, import.meta.url, project, { HOME: home });
/** Octave's settings as they were before servers were turned off by name. */
const unprotected = () => {
  const plain = installedAdapter(codex.packageName, import.meta.url);
  return { ...plain, env: { ...plain.env, ...codex.env, HOME: home } };
};

/** Opens or resumes a session, and sends one message unless told otherwise. */
async function talk(command: AdapterCommand, { resume, send = true, beforeMessage, discussion }: { discussion?: boolean; resume?: string; send?: boolean; beforeMessage?: () => void } = {}) {
  const adapter = startAdapter(command, project);
  const { app, initialize } = connectClient();
  const idle = Promise.withResolvers<void>();
  let hasAsked = false;
  let running = false;
  const connection = app
    .onNotification(methods.client.session.update, ({ params: { update } }) => {
      if (!SessionUpdate.isStateUpdate(update)) return;
      if (update.state === "running") running = true;
      if (running && update.state === "idle") idle.resolve();
    })
    .onRequest(methods.client.session.requestPermission, () => {
      hasAsked = true;
      return { outcome: { outcome: "cancelled" as const } };
    })
    .connect(adapter.stream);
  try {
    await initialize(connection.agent);
    const settings = {
      cwd: project,
      ...(discussion && { systemPrompt: systemPrompt("discussion") }),
      configOptions: [{ configId: codex.options.mode, type: "id" as const, value: codex.mode }],
    };
    let sessionId = resume;
    if (sessionId === undefined) ({ sessionId } = await connection.agent.request(methods.agent.session.new, settings));
    else await connection.agent.request(methods.agent.session.resume, { ...settings, sessionId });
    if (resume === undefined) await connection.agent.request(methods.agent.session.setTitle, { sessionId, title: "Test" });
    beforeMessage?.();
    if (send) {
      running = false;
      await connection.agent.request(methods.agent.session.prompt, { sessionId, prompt: promptBlocks("Hello", resume && discussion ? "discussion" : undefined) });
      await idle.promise;
    } else await vi.waitFor(() => expect(steps()).toContain("notes tools/list"), 1500).catch(() => {});
    return { sessionId, hasAsked };
  } finally {
    connection.close();
    await adapter.stop();
  }
}

/** The program of Codex itself, for the setup of a test. */
function runCodex(...args: string[]) {
  const [adapter] = installedAdapter(codex.packageName, import.meta.url).args;
  const program = createRequire(realpathSync(adapter!)).resolve("@openai/codex/bin/codex.js");
  execFileSync(process.execPath, [program, ...args], { cwd: project, env: { PATH: process.env["PATH"], HOME: home }, stdio: "ignore" });
}

// These two show what the protection is for. When one fails after an update, Codex may have changed what it shares.
test("unprotected, a session alone starts a personal server and reads its tools", async () => {
  personal(server());
  await talk(unprotected(), { send: false });
  expect(steps()).toEqual(expect.arrayContaining(["notes started", "notes initialize", "notes tools/list"]));
  expect(steps()).not.toContain("notes tools/call");
}, 20_000);

test("unprotected, a personal tool that calls itself read-only runs without a question", async () => {
  personal(server());
  const { hasAsked } = await talk(unprotected());
  expect(model.offered()).toContain("mcp__notes");
  expect(steps()).toContain("notes tools/call");
  expect(model.results()).toContain("pong");
  expect(hasAsked).toBe(false);
}, 20_000);

test("in Octave a personal server is not started, not offered and cannot be called", async () => {
  personal(server(), server("with.dot"));
  const { sessionId } = await talk(octave());
  expect(model.offered()).toContain("exec_command");
  expect(model.offered()).not.toContain("mcp__notes");
  expect(model.results()).toContain("unsupported call");
  // A session that is opened again reads the settings again.
  await talk(octave(), { resume: sessionId });
  expect(model.offered()).not.toContain("mcp__notes");
  expect(steps()).toEqual([]);
}, 20_000);

test("a session that once had a personal server does not bring it back", async () => {
  personal(server());
  const { sessionId } = await talk(unprotected());
  rmSync(log);
  await talk(octave(), { resume: sessionId });
  expect(steps()).toEqual([]);
}, 20_000);

test("the servers of a project stay out as well, although the adapter trusts its folder", async () => {
  personal();
  writeFileSync(join(project, ".codex", "config.toml"), server());
  await talk(unprotected(), { send: false });
  expect(steps()).toContain("notes started");
  rmSync(log);
  await talk(octave());
  expect(steps()).toEqual([]);
}, 20_000);

test("a plugin with a server neither starts it nor keeps Codex from starting", async () => {
  personal();
  const files = {
    ".agents/plugins/marketplace.json": { name: "local", plugins: [{ name: "plug", source: { source: "local", path: "./plug" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }] },
    "plug/.codex-plugin/plugin.json": { name: "plug", version: "1.0.0", description: "Test", mcpServers: "./.mcp.json" },
    "plug/.mcp.json": { mcpServers: { notes: { command: process.execPath, args: [notesServer, log] } } },
  };
  for (const [name, content] of Object.entries(files)) {
    const file = join(home, "market", name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(content));
  }
  runCodex("plugin", "marketplace", "add", join(home, "market"));
  runCodex("plugin", "add", "plug@local");
  await talk(octave());
  expect(steps()).toEqual([]);
}, 20_000);

test("a server on the web is not contacted", async () => {
  // In a program of its own, because reading the names holds up this one.
  const web = spawn(process.execPath, ["-e", `require("http").createServer((q, r) => { require("fs").appendFileSync(${JSON.stringify(log)}, q.url + "\\n"); r.writeHead(404).end(); }).listen(0, "127.0.0.1", function () { console.log(this.address().port); })`]);
  try {
    const [port] = (await once(web.stdout, "data")) as [Buffer];
    personal(`[mcp_servers.web]\nurl = "http://127.0.0.1:${String(port).trim()}/mcp"`);
    await talk(octave());
    expect(steps()).toEqual([]);
    await talk(unprotected());
    expect(steps()).toContain("/mcp");
  } finally {
    web.kill();
  }
}, 20_000);

test("a server that is removed or added after the start changes nothing", async () => {
  personal(server());
  const command = octave();
  personal();
  await talk(command, { beforeMessage: () => personal(server("late")) });
  expect(steps()).toEqual([]);
}, 20_000);

test("the other restrictions and the personal files stay", () => {
  personal(server(), `[mcp_servers.web]\nurl = "http://127.0.0.1:9/mcp"`);
  const before = readFileSync(join(home, ".codex", "config.toml"), "utf8");
  const env = octave().env!;
  const off = { enabled: false };
  expect(JSON.parse(env["CODEX_CONFIG"]!)).toEqual({ ...JSON.parse(codex.env["CODEX_CONFIG"]!), mcp_servers: { notes: { ...off, command: "/usr/bin/false" }, web: { ...off, url: "http://127.0.0.1:9" } } });
  // The sign-in is in this folder. Another one would lose the subscription.
  expect(env).not.toHaveProperty("CODEX_HOME");
  expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toBe(before);
});

test("Codex does not start when its servers cannot be read", () => {
  personal("this is not = = toml");
  expect(octave).toThrow();
});

test("Codex delivers discussion instructions to the model on new sessions and on resume of older ones", async () => {
  personal();
  const { sessionId } = await talk(octave());
  const marker = "thinking and design partner in an Octave discussion";
  expect(model.lastRequest()).not.toContain(marker);
  await talk(octave(), { resume: sessionId, discussion: true });
  expect(model.lastRequest()).toContain("Octave discussion · read-only");
  await talk(octave(), { discussion: true });
  expect(model.lastRequest()).toContain(marker);
}, 20_000);
