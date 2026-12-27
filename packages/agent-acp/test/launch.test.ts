import { rmSync } from "node:fs";
import { expect, test } from "vitest";
import { log, model, octave, personal, server, steps, talk, unprotected } from "./launch-setup.ts";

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
