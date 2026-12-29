import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { test } from "./launch-setup.ts";

// These two show what the protection is for. When one fails after an update, Codex may have changed what it shares.
test.concurrent("unprotected, a session alone starts a personal server and reads its tools", async ({ launch }) => {
  const { personal, server, steps, talk, unprotected } = launch;
  personal(server());
  await talk(unprotected(), { send: false });
  expect(steps()).toEqual(expect.arrayContaining(["notes started", "notes initialize", "notes tools/list"]));
  expect(steps()).not.toContain("notes tools/call");
}, 20_000);

test.concurrent("unprotected, a personal tool that calls itself read-only runs without a question", async ({ launch }) => {
  const { model, personal, server, steps, talk, unprotected } = launch;
  personal(server());
  const { hasAsked } = await talk(unprotected());
  expect(model.offered()).toContain("mcp__notes");
  expect(steps()).toContain("notes tools/call");
  expect(model.results()).toContain("pong");
  expect(hasAsked).toBe(false);
}, 20_000);

test.concurrent("in Octave a personal server is not started, not offered and cannot be called", async ({ launch }) => {
  const { model, octave, personal, server, steps, talk } = launch;
  personal(server(), server("with.dot"));
  const { sessionId } = await talk(await octave());
  expect(model.offered()).toContain("exec_command");
  expect(model.offered()).not.toContain("mcp__notes");
  expect(model.results()).toContain("unsupported call");
  // A session that is opened again reads the settings again.
  await talk(await octave(), { resume: sessionId });
  expect(model.offered()).not.toContain("mcp__notes");
  expect(steps()).toEqual([]);
}, 20_000);

test.concurrent("a real Codex draft can research without starting a personal server or saving a conversation", async ({ launch }) => {
  const { home, model, octave, personal, server, steps, talk } = launch;
  personal(server());
  const additionalDirectories = [join(home, "attached")];
  const config = join(home, "attached", ".codex");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "config.toml"), server("attached"));
  const { sessionId } = await talk(await octave(additionalDirectories), { draft: true, additionalDirectories });
  expect(model.offered()).toContain("exec_command");
  expect(model.results()).toContain("unsupported call");
  expect(steps()).toEqual([]);
  const sessions = join(home, ".codex", "sessions");
  if (existsSync(sessions)) expect(readdirSync(sessions, { recursive: true }).join(" ")).not.toContain(sessionId);
}, 20_000);

test.concurrent("a session that once had a personal server does not bring it back", async ({ launch }) => {
  const { log, octave, personal, server, steps, talk, unprotected } = launch;
  personal(server());
  const { sessionId } = await talk(unprotected());
  rmSync(log);
  await talk(await octave(), { resume: sessionId });
  expect(steps()).toEqual([]);
}, 20_000);
