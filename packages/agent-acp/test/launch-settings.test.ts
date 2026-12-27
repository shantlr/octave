import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { codex, home, model, octave, personal, server, talk } from "./launch-setup.ts";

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
