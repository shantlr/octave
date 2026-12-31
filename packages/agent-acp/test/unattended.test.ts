import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { providers } from "../src/providers.ts";
import { runnerEnvironment, startUnattended, unattended, unattendedRequest } from "../src/unattended.ts";

const place = { folder: "/home/me/brainstorm-1", project: "/home/me/disk [a]/session-1" };
type Options = { tools: string[]; sandbox?: object; settings?: { permissions: Record<string, string[]> } };
const claude = (kind: "implementation" | "brainstorm" | "discussion") => {
  const { mode, env, sessionMeta } = unattended(providers["claude-code"], { ...place, kind });
  return { mode, env, options: (sessionMeta as { claudeCode: { options: Options } }).claudeCode.options };
};

test("Claude Code gets only the tools that its work needs, and asks for nothing", () => {
  expect(claude("discussion")).toMatchObject({ mode: "default", options: { tools: ["Read", "Glob", "Grep"] } });
  expect(claude("discussion").options.sandbox).toBeUndefined();
  const brainstorm = claude("brainstorm");
  expect(brainstorm).toMatchObject({ mode: "acceptEdits", options: { tools: ["Read", "Glob", "Grep", "Edit", "Write"], sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false } } });
  expect(brainstorm.options.settings!.permissions).toEqual({ allow: ["Read(//home/me/disk \\[a\\]/session-1/**)"], deny: ["Edit(//home/me/disk \\[a\\]/session-1/**)"] });
  expect(claude("implementation").options.tools).toContain("Bash");
});

test("a tool of Octave may take any time", () => {
  expect(claude("brainstorm").env).toMatchObject({ MCP_TOOL_TIMEOUT: "2147483647", CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0" });
});

test("Codex keeps its sandbox and never asks", () => {
  expect(unattended(providers.codex, { ...place, kind: "implementation" }).mode).toBe("workspace-write");
  expect(unattended(providers.codex, { ...place, kind: "discussion" }).mode).toBe("read-only");
  const request = { id: 1, method: "thread/start", params: { approvalPolicy: "on-request", sandbox: "workspace-write", config: { mcp_servers: { octave: { url: "http://127.0.0.1:1" }, mine: { url: "x" } } } } };
  expect(JSON.parse(unattendedRequest(JSON.stringify(request)))).toEqual({ ...request, params: { ...request.params, approvalPolicy: "never", config: { mcp_servers: { octave: { url: "http://127.0.0.1:1", tool_timeout_sec: 2_147_483 }, mine: { url: "x" } } } } });
  const answer = '{"id":1,"result":{}}';
  expect(unattendedRequest(answer)).toBe(answer);
});

test("nothing on the runner can turn a subscription into a bill", () => {
  expect(runnerEnvironment({ PATH: "/bin", OPENAI_API_KEY: "a", CODEX_API_KEY: "a", OPENAI_BASE_URL: "a", ANTHROPIC_API_KEY: "a", ANTHROPIC_AUTH_TOKEN: "a", ANTHROPIC_BASE_URL: "a", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1" })).toEqual({ PATH: "/bin" });
});

test("Codex starts through the program that keeps it from asking, also when its adapter is linked", async () => {
  const folder = mkdtempSync(join(tmpdir(), "octave-unattended-"));
  try {
    const adapter = startUnattended(providers.codex, join(import.meta.dirname, "../package.json"), folder, { folder, relay: ["/bin/node", "/it's/runner.mjs", "codex"] });
    await adapter.stop();
    expect(readFileSync(join(folder, "codex"), "utf8")).toMatch(/^#!\/bin\/sh\nexec '\/bin\/node' '\/it'\\''s\/runner\.mjs' 'codex' '.*@openai\/codex\/bin\/codex\.js' "\$@"\n$/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
