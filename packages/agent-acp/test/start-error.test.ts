import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { SteerableMessage } from "@octave/core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { startAdapter } from "../src/adapter.ts";
import { AcpConnector, type AcpConnectorOptions } from "../src/connector.ts";
import { readable } from "../src/start-error.ts";
import { fakeAdapter, messageLog, run, type FakeBehavior } from "./support.ts";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-start-error-")));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const onRunner = () => ({ unattended: { kind: "discussion" as const, folder, project: folder } });

async function endOf(start: AcpConnectorOptions["start"], { providerSessionId = null, ...options }: Partial<AcpConnectorOptions> & { providerSessionId?: string | null } = onRunner()) {
  const { receive, waitFor } = messageLog<SteerableMessage>();
  const connector = new AcpConnector({ folder, start, ...options });
  connector.connectSteerable(run({ session: { id: "s", providerSessionId } }), receive);
  const end = await waitFor(5000, "completed", "failed", "cancelled");
  await connector.closeAll();
  return end;
}
const refusing = (error: unknown, behavior: FakeBehavior = {}) => () => fakeAdapter({ identity: "account", ...behavior, onOpen: () => { throw error; } }).adapter;
/** A real program that ends before it answers anything. */
const ending = (script: string): AcpConnectorOptions["start"] => (_provider, cwd) => {
  const file = join(folder, "agent.mjs");
  writeFileSync(file, script);
  return startAdapter({ command: process.execPath, args: [file] }, cwd, { keepsErrors: true });
};
const failed = { type: "failed", code: "start-failed", isUnsent: true };
const missing = "Claude native binary not found for linux-x64. Reinstall @anthropic-ai/claude-agent-sdk without --omit=optional, or set CLAUDE_CODE_EXECUTABLE.";

test("an agent on a runner that refuses to start says why", async () => {
  expect(await endOf(refusing(new RequestError(-32603, "Internal error", { details: missing })))).toMatchObject({ ...failed, startError: { reason: missing } });
  const sandbox = "Sandbox required but unavailable: bubblewrap (bwrap) not installed";
  expect(await endOf(refusing(new RequestError(-32603, `Internal error: ${sandbox}`, { startupFailureReason: "sandbox_unavailable" })))).toMatchObject({ ...failed, startError: { reason: sandbox } });
});

test("the reason comes from the session when the account cannot be asked either", async () => {
  const end = await endOf(refusing(new RequestError(-32603, "Internal error", { details: missing }), { refusesAccount: new RequestError(-32603, "No status") }));
  expect(end).toMatchObject({ ...failed, startError: { reason: missing } });
});

test("one that ends without an answer shows the last of its error output, or that there is none", async () => {
  const lines = Array.from({ length: 2000 }, (_, index) => `Loading part ${index}`).join("\\n");
  expect(await endOf(ending(`process.stderr.write("${lines}\\nCannot open /srv/work: read-only\\n"); process.exitCode = 1;`))).toEqual({
    ...failed, sequence: 1, startError: { isOutput: true, reason: expect.stringMatching(/^…Loading part 1993\n(?:.+\n)+Cannot open \/srv\/work: read-only$/) },
  });
  expect(await endOf(ending("process.exitCode = 1;"))).toEqual({ ...failed, sequence: 1, startError: { reason: null } });
});

test("nothing of it is said about an agent on this Mac", async () => {
  expect(await endOf(refusing(new RequestError(-32603, missing)), {})).toEqual({ ...failed, sequence: 1 });
});

test("a session that goes on is only lost when the agent does not have it", async () => {
  const resume = (error: unknown) => endOf(() => fakeAdapter({ identity: "account", onResume: () => { throw error; } }).adapter, { ...onRunner(), providerSessionId: "session-1" });
  expect(await resume(new RequestError(-32603, "Internal error", { details: missing }))).toMatchObject({ ...failed, startError: { reason: missing } });
  for (const gone of [new RequestError(-32002, "Resource not found"), new RequestError(-32600, "no rollout found for thread id 1"), new RequestError(-32603, "No conversation found with session ID: 1")]) {
    expect(await resume(gone)).toEqual({ type: "failed", code: "session-lost", isUnsent: true, sequence: 1 });
  }
});

test("no account, key or token stays in the text", () => {
  const key = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4";
  const text = [
    "Signed in as ana.example+work@mail.example.com (Organization: Example Industries, plan: max)",
    `Authorization: Bearer ${key}`, "ANTHROPIC_API_KEY=sk-ant-api03-abcdef", '{"access_token": "short", "refreshToken":"other"}', "key sk-proj-abcdefgh and ghp_abcdefgh1234",
    `Got ${key} and eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N`,
    "See https://ana:pass1@example.com/login?code=private#part", "org-AbCdEf123456 0b5e1c2a-1111-4222-8333-abcdefabcdef",
  ];
  for (const line of text) {
    expect(readable(line)).not.toMatch(/ana|example\+|Industries|max|a1B2|abcdef|short|other|eyJ|dozj|pass1|private|AbCd|0b5e/);
  }
  // Cut only afterwards, so half of a key cannot be left.
  expect(readable(`${"word ".repeat(118)}sk-ant-api03-abcdef`)).not.toContain("sk-ant");
});

test("what says how to fix it stays", () => {
  for (const line of [missing, "Error: Missing optional dependency @openai/codex-linux-x64. Reinstall Codex: npm install -g @openai/codex@latest", "node: v24.24.0, codex@0.179.0-linux-x64",
    "Unexpected token } in JSON at position 5", "permissions.deny: Expected array", "Sandbox required but unavailable: socat not installed"]) expect(readable(line)).toBe(line);
  expect(readable("Claude Code skipped the invalid settings file /home/ana/.claude/settings.json (Invalid or malformed JSON)")).toBe("Claude Code skipped the invalid settings file ~/.claude/settings.json (Invalid or malformed JSON)");
  expect(readable("/srv/runner/x is gone", "start", "/srv/runner")).toBe("~/x is gone");
  expect(readable("\u001b[31mFailed\u001b[0m\u0007\n    at start (/srv/a.js:1:2)\n\nTry again")).toBe("Failed\nTry again");
  expect(readable("word ".repeat(500))).toHaveLength(600);
});
