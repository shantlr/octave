import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { methods, SessionUpdate } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { installedAdapter, startAdapter, type AdapterCommand } from "../src/adapter.ts";
import { promptBlocks, systemPrompt } from "../src/instructions.ts";
import { agentCommand } from "../src/launch.ts";
import { drafting, providers, researching } from "../src/providers.ts";
import { connectClient } from "../src/session.ts";
import { startLocalModel } from "./mcp/local-model.ts";

// Shared by the test files beside it. Each file is a process of its own, so they run at the same time.

// The real Codex, with a home of its own. Nobody is signed in there, and the model is a program on this computer.
export const { codex } = providers;

export const notesServer = fileURLToPath(new URL("mcp/notes-server.ts", import.meta.url));
export let home: string;
export let project: string;
export let log: string;
export let model: Awaited<ReturnType<typeof startLocalModel>>;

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

export const personal = (...parts: string[]) =>
  writeFileSync(join(home, ".codex", "config.toml"), [`model = "none"\nmodel_provider = "local"\n[model_providers.local]\nname = "Local"\nbase_url = "${model.url}"\nwire_api = "responses"`, ...parts].join("\n"));

export const server = (name = "notes") => `[mcp_servers."${name}"]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([notesServer, log, name])}`;
export const steps = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
export const octave = (roots?: string[]) => agentCommand(roots ? researching(codex, roots) : codex, import.meta.url, project, { HOME: home });

/** Octave's settings as they were before servers were turned off by name. */
export const unprotected = () => {
  const plain = installedAdapter(codex.packageName, import.meta.url);
  return { ...plain, env: { ...plain.env, ...codex.env, HOME: home } };
};

/** Opens or resumes a session, and sends one message unless told otherwise. */
export async function talk(command: AdapterCommand, { resume, send = true, beforeMessage, discussion, draft, additionalDirectories }: { additionalDirectories?: string[]; draft?: boolean; discussion?: boolean; resume?: string; send?: boolean; beforeMessage?: () => void } = {}) {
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
      ...(additionalDirectories && { additionalDirectories }),
      ...(draft && { systemPrompt: systemPrompt("draft"), _meta: drafting(codex).sessionMeta! }),
      ...(discussion && { systemPrompt: systemPrompt("discussion") }),
      configOptions: [{ configId: codex.options.mode, type: "id" as const, value: codex.mode }],
    };
    let sessionId = resume;
    if (sessionId === undefined) ({ sessionId } = await connection.agent.request(methods.agent.session.new, settings));
    else await connection.agent.request(methods.agent.session.resume, { ...settings, sessionId });
    if (!draft && resume === undefined) await connection.agent.request(methods.agent.session.setTitle, { sessionId, title: "Test" });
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
export function runCodex(...args: string[]) {
  const [adapter] = installedAdapter(codex.packageName, import.meta.url).args;
  const program = createRequire(realpathSync(adapter!)).resolve("@openai/codex/bin/codex.js");
  execFileSync(process.execPath, [program, ...args], { cwd: project, env: { PATH: process.env["PATH"], HOME: home }, stdio: "ignore" });
}
