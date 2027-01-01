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
      for (const extra of [{ cwd: "/tmp" }, { additionalPermissions: {} }]) {
        expect(standardCommand(request(command, codex, extra), backend, "/")).toBeUndefined();
      }
      // Claude Code runs exactly these outside of its sandbox anyway.
      expect(standardCommand(request(command, codex, { dangerouslyDisableSandbox: true }), backend, "/")).toBe(codex ? undefined : "routine");
    }
    for (const command of sensitive) {
      expect(await policy.policy(request(command, codex), true, "one")).toMatchObject({ command: undefined, sensitive: command });
    }
    for (const command of routine) {
      expect(standardCommand(request(command, codex), backend, "/")).toBe(codex ? undefined : "routine");
    }
    expect(standardCommand(request("/bin/df -h", codex, { dangerouslyDisableSandbox: true }), backend, "/")).toBeUndefined();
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
  const answer = policy.decide(probe, new AbortController().signal, result);
  policy.answer("1", "deny");
  expect(await answer).toBe("deny");
  expect(events[0]).toMatchObject({ title: "/bin/ps -p 1 -o args", outsideSandbox: true });
});

test("the sandbox decides about a command in an attached repository that was replaced with an ordinary directory", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "former-project-")));
  const policy = new SessionPermissions({ role: "brainstorm", provider: providers["claude-code"], cwd: "/workspace", researchRoots: [root] }, () => {});
  try {
    expect(await policy.policy(request(`/bin/ls '${root}'`, false), true, "one")).toEqual({ allow: "one" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Claude Code runs what stays in its sandbox, and the person decides about process commands and what leaves the one of Codex", async () => {
  const claude = new SessionPermissions({ role: "brainstorm", provider: providers["claude-code"], cwd: "/work" }, () => {});
  const codex = new SessionPermissions({ role: "brainstorm", provider: providers.codex, cwd: "/work" }, () => {});
  const text = "cp -R studio/a/v1 studio/a/v2 && python3 - <<'E'\nprint(1)\nE";
  for (const parent of [true, false]) {
    expect(await claude.policy(request(text, false), parent, "one")).toEqual({ allow: "one" });
    const leaves = request("touch x", false, { dangerouslyDisableSandbox: true });
    expect(await claude.policy(leaves, parent, "one")).toEqual({ command: undefined, shell: { text: "touch x", outsideSandbox: true } });
    // It cannot start there, so the only question is the one about leaving.
    expect(await claude.policy(request("ps eww", false), parent, "one")).toEqual({ allow: "one" });
    for (const inspection of ["ps eww | head", "echo a; /bin/ps -A -o pid,args"]) {
      expect(await claude.policy(request(inspection, false), parent, "one")).toEqual({ command: undefined, shell: { text: inspection, outsideSandbox: false } });
    }
    // Without a way to allow it once, nothing is allowed.
    expect(await claude.policy(request("touch x", false), parent, undefined)).toEqual({ deny: true });
    const implementation = new SessionPermissions({ role: "implementation", provider: providers["claude-code"], cwd: "/work" }, () => {});
    expect(await implementation.policy(request(text, false), parent, "one")).toEqual({ command: undefined });
    expect(await implementation.policy(leaves, parent, "one")).toEqual({ command: undefined, shell: { text: "touch x", outsideSandbox: true } });
    expect(await codex.policy(request("touch x", true), parent, "one")).toEqual({ command: undefined, shell: { text: "touch x", directory: "/", outsideSandbox: true } });
  }
  for (const [command, shown] of [
    [`/bin/zsh -lc "echo 'a' && cp \\"b\\" c"`, `echo 'a' && cp "b" c`],
    ["/bin/zsh -lc 'ls' extra", "/bin/zsh -lc 'ls' extra"],
    ["/tmp/bin/zsh -lc 'ls'", "/tmp/bin/zsh -lc 'ls'"],
  ] as const) expect(await codex.policy(request("", true, { command }), true, "one")).toMatchObject({ shell: { text: shown } });
  // These ask for more than the command, so the question says what. One that it cannot describe stays blocked.
  const more = request("touch x", true, { additionalPermissions: { fileSystem: { write: ["/repo"] } } });
  expect(await codex.policy(more, true, "one")).toMatchObject({ card: { title: "touch x", detail: expect.stringContaining("Read and edit /repo") } });
  expect(await codex.policy(request("touch x", true, { url: "https://example.invalid" }), true, "one")).toEqual({ deny: true });
  for (const [provider, isCodex] of [[providers.codex, true], [providers["claude-code"], false]] as const) {
    expect(await new SessionPermissions({ role: "draft", provider, cwd: "/work" }, () => {}).policy(request("touch x", isCodex), true, "one")).toEqual({ deny: true });
  }
});
