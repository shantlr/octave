import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { standardCommand } from "../src/standard.ts";
import { SessionPermissions } from "../src/session-permissions.ts";
import { providers } from "../src/providers.ts";
import { processes, routine, sensitive } from "../src/diagnostics.ts";

function request(command: string, codex: boolean, extra = {}): RequestPermissionRequest {
  const input = codex ? { command: `/bin/zsh -lc '${command}'`, cwd: "/" } : { command };
  return {
    sessionId: "test", title: "Run command?", options: [],
    subject: { type: "tool_call", toolCall: {
      toolCallId: "call", title: "Inspect CPU", kind: "execute", name: codex ? "exec_command" : "Bash", rawInput: { ...input, ...extra },
    } },
  };
}

for (const backend of ["claude-code", "codex"] as const) {
  const codex = backend === "codex";
  test.each(["brainstorm", "implementation"] as const)(`${backend} %s grants only complete parent inspections once`, async role => {
    const policy = new SessionPermissions({ role, provider: providers[backend], cwd: "/" }, () => {});
    for (const command of processes) {
      const probe = request(command, codex);
      expect(await policy.policy(probe, true, "one")).toEqual({ allow: "one" });
      expect(await policy.policy(probe, false, "one")).not.toHaveProperty("allow");
      expect(await policy.policy(probe, true, undefined)).not.toHaveProperty("allow");
      for (const suffix of ["; kill 1", " && pwd", " | cat", " >file", " -o args", "\nwhoami", " $(id)"]) {
        expect(standardCommand(request(command + suffix, codex), backend, "/")).toBeUndefined();
      }
      for (const extra of [{ cwd: "/tmp" }, { additionalPermissions: {} }, { dangerouslyDisableSandbox: true }]) {
        expect(standardCommand(request(command, codex, extra), backend, "/")).toBeUndefined();
      }
    }
    for (const command of sensitive) {
      expect(await policy.policy(request(command, codex), true, "one")).toEqual({ command: undefined, sensitive: command });
    }
    for (const command of routine) {
      expect(standardCommand(request(command, codex), backend, "/")).toBe(codex ? undefined : "routine");
    }
    for (const command of ["ps eww", "/bin/ps", "git status", "./bash --version", "curl localhost", "/bin/kill 1"]) {
      expect(standardCommand(request(command, codex), backend, "/")).toBeUndefined();
    }
  });
}

test("Bash file operands must be absolute, canonical and inside the workspace", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sample space ")));
  const inspect = (command: string) => standardCommand(request(command, false), "claude-code", root);
  try {
    writeFileSync(join(root, "note"), "sample");
    symlinkSync("/etc", join(root, "link"));
    expect(inspect(`/bin/ls '${root}'`)).toBe("routine");
    for (const tool of ["/bin/cat", "/usr/bin/grep -F -e sample", "/usr/bin/stat"]) {
      expect(inspect(`${tool} '${root}/note'`)).toBe("routine");
      for (const target of ["/etc/hosts", `${root}/link/hosts`, `${root}/../`, "note", `${root}/note' && echo 'x`]) {
        expect(inspect(`${tool} '${target}'`)).toBeUndefined();
      }
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a sensitive prompt identifies the actual command even if the display title omits arguments", async () => {
  const events: unknown[] = [];
  const policy = new SessionPermissions({ role: "brainstorm", provider: providers.codex, cwd: "/" }, event => events.push(event));
  const probe = request("/bin/ps -p 1 -o args", true);
  const result = await policy.policy(probe, true, "one");
  if (!("command" in result)) throw new Error("Expected an explicit decision");
  const answer = policy.prompt(probe, new AbortController().signal, result.command, result.sensitive);
  policy.answer("1", "deny");
  expect(await answer).toBe("deny");
  expect(events[0]).toMatchObject({ title: expect.stringContaining("/bin/ps -p 1 -o args") });
});

test("Bash loses access when an attached repository is replaced with an ordinary directory", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "former-project-")));
  const policy = new SessionPermissions({ role: "brainstorm", provider: providers["claude-code"], cwd: "/workspace", researchRoots: [root] }, () => {});
  try {
    expect(await policy.policy(request(`/bin/ls '${root}'`, false), true, "one")).toEqual({ deny: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
