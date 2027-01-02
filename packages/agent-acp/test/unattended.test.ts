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

test("Claude Code gets only the tools that its work needs, and works in its sandbox without a question", () => {
  expect(claude("discussion")).toMatchObject({ mode: "default", options: { tools: ["Read", "Glob", "Grep"] } });
  expect(claude("discussion").options.sandbox).toBeUndefined();
  const brainstorm = claude("brainstorm");
  expect(brainstorm).toMatchObject({ mode: "acceptEdits", options: { tools: ["Read", "Glob", "Grep", "Edit", "Write"], sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false } } });
  expect(brainstorm.options.settings!.permissions).toEqual({ allow: ["Read(//home/me/disk \\[a\\]/session-1/**)"], ask: ["Edit(//home/me/disk \\[a\\]/session-1/**)"] });
  const implementation = claude("implementation").options;
  expect(implementation).toMatchObject({ tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash"], sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: true } });
  // Without it, Claude Code asks about a command with a variable in a file name.
  expect(implementation.settings!.permissions).toEqual({ allow: ["Bash"], ask: ["Bash(dangerouslyDisableSandbox:true)"] });
});

test("a tool of Octave may take any time", () => {
  expect(claude("brainstorm").env).toMatchObject({ MCP_TOOL_TIMEOUT: "2147483647", CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0" });
});

test("Codex keeps its sandbox, and only the person lets a command out of it", () => {
  expect(unattended(providers.codex, { ...place, kind: "implementation" }).mode).toBe("workspace-write");
  expect(unattended(providers.codex, { ...place, kind: "discussion" }).mode).toBe("read-only");
  expect(JSON.parse(unattended(providers.codex, { ...place, kind: "implementation" }).env["CODEX_CONFIG"]!)).toMatchObject({ approval_policy: "on-request", approvals_reviewer: "user" });
  // The profile of the person would put other versions first again.
  const config = (more: object) => JSON.parse(unattended(providers.codex, { ...place, ...more, kind: "implementation" }).env["CODEX_CONFIG"]!) as Record<string, unknown>;
  expect([config({})["allow_login_shell"], config({ hasTools: true })["allow_login_shell"]]).toEqual([undefined, false]);
  const request = { id: 1, method: "thread/start", params: { approvalPolicy: "on-request", config: { mcp_servers: { octave: { url: "http://127.0.0.1" }, other: {} } } } };
  expect(JSON.parse(unattendedRequest(JSON.stringify(request)))).toEqual({ ...request, params: { ...request.params, config: { mcp_servers: { octave: { url: "http://127.0.0.1", tool_timeout_sec: 2_147_483 }, other: {} } } } });
  for (const line of ['{"id":1,"result":{}}', '{"id":2,"method":"turn/start","params":{"approvalPolicy":"on-request"}}']) expect(unattendedRequest(line)).toBe(line);
});

test("sockets are allowed only where the worker hides those of the machine", () => {
  const settings = (more: object) => {
    const config = JSON.parse(unattended(providers.codex, { ...place, ...more, kind: "implementation" }).env["CODEX_CONFIG"]!) as Record<string, unknown>;
    const { sessionMeta } = unattended(providers["claude-code"], { ...place, ...more, kind: "implementation" });
    return [config["sandbox_workspace_write"], config["features"], (sessionMeta as { claudeCode: { options: { sandbox: { network?: object } } } }).claudeCode.options.sandbox.network];
  };
  expect(settings({})).toEqual([undefined, undefined, undefined]);
  // `network_access` without the proxy would open the network.
  expect(settings({ isPrivate: true })).toEqual([{ network_access: true, exclude_slash_tmp: true }, { network_proxy: { enabled: true, dangerously_allow_all_unix_sockets: true } }, { allowAllUnixSockets: true }]);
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
