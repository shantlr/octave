import { stopChild } from "../../../tests/support/lifetime.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect } from "vitest";
import { notesServer, test } from "./launch-setup.ts";

test.concurrent("the servers of a project stay out as well, although the adapter trusts its folder", async ({ launch }) => {
  const { log, octave, personal, project, server, steps, talk, unprotected } = launch;
  personal();
  writeFileSync(join(project, ".codex", "config.toml"), server());
  await talk(unprotected(), { send: false });
  expect(steps()).toContain("notes started");
  rmSync(log);
  await talk(await octave());
  expect(steps()).toEqual([]);
}, 20_000);

test.concurrent("a plugin with a server neither starts it nor keeps Codex from starting", async ({ launch }) => {
  const { home, log, octave, personal, runCodex, steps, talk } = launch;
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
  await talk(await octave());
  expect(steps()).toEqual([]);
}, 20_000);

test.concurrent("a server on the web is not contacted", async ({ launch }) => {
  const { log, octave, personal, steps, talk, unprotected } = launch;
  const web = spawn(process.execPath, ["-e", `process.stdin.resume().on("end",()=>process.exit());require("http").createServer((q, r) => { require("fs").appendFileSync(${JSON.stringify(log)}, q.url + "\\n"); r.writeHead(404).end(); }).listen(0, "127.0.0.1", function () { console.log(this.address().port); })`]);
  try {
    const [port] = (await once(web.stdout, "data")) as [Buffer];
    personal(`[mcp_servers.web]\nurl = "http://127.0.0.1:${String(port).trim()}/mcp"`);
    await talk(await octave());
    expect(steps()).toEqual([]);
    await talk(unprotected());
    expect(steps()).toContain("/mcp");
  } finally {
    await stopChild(web);
  }
}, 20_000);

test.concurrent("a server that is removed or added after the start changes nothing", async ({ launch }) => {
  const { octave, personal, server, steps, talk } = launch;
  personal(server());
  const command = await octave();
  personal();
  await talk(command, { beforeMessage: () => personal(server("late")) });
  expect(steps()).toEqual([]);
}, 20_000);
