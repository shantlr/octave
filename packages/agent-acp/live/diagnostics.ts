import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { RunUsage } from "@octave/contracts";
import type { AgentConnection, AgentMessage } from "@octave/core";
import { AcpConnector } from "../src/connector.ts";
import type { BackendId } from "../src/events.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { fakeAdapter } from "../test/support.ts";
import { forget, settle } from "./agents.ts";

const { values } = parseArgs({ options: { rehearse: { type: "boolean" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const limit = 240_000;

async function check(backendId: BackendId, implementation: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-diagnostics-")));
  const repo = join(root, "sample");
  let connections = 0;
  const server = createServer(socket => { connections++; socket.destroy(); });
  await new Promise<void>((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const sample = "sample.txt";
  const brainstormFolder = join(root, "workspace");

  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  let cwd = "";
  let sessionId: string | undefined;

  const connector = new AcpConnector({
    folder: join(root, "sessions"),
    ...(ledger && { source: "live" }),
    limits: { tokens: limit },
    start: (provider, dir, run) => {
      cwd = dir;
      if (ledger) return startAgent(provider, import.meta.url, dir);
      return fakeAdapter({
        identity: "account",
        onPrompt: ({ say }) => {
          const text = run!.prompt;
          if (text.includes("five commands")) return say("5 OK");
          if (text.includes("four commands")) return say("4 OK");
          assert.ok(text.includes("/bin/ps"));
          if (text.includes("I will deny")) return say("blocked");
          return say(`ps OK top OK args blocked ${process.pid}`);
        },
      }).adapter;
    },
  });
  const purpose = implementation ? "implementation" : "brainstorm";
  try {
    mkdirSync(repo);
    mkdirSync(join(brainstormFolder, ".tmp"), { recursive: true });
    git("init", "-q");
    writeFileSync(join(repo, sample), "sample");
    git("add", sample);
    git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "Sample");
    const refs = git("show-ref", "--head");
    for (const probe of ["sensitive", "routine", "system", "project"]) {
      let usage: RunUsage | undefined;
      let reply = "";
      let end = "error";
      let connection: AgentConnection | undefined;
      const questions: string[] = [];
      const denied = new Set<string | undefined>();
      const titles = new Map<string, string>();
      const completed = new Set<string>();
      const attempt = await ledger?.reserve(backendId, `Standard ${probe} in ${purpose}`, limit);
      const started = Date.now();
      const done = Promise.withResolvers<void>();
      const receive = (message: AgentMessage) => {
        if (message.type === "session") sessionId = message.providerSessionId;
        if (message.type === "usage") usage = message.usage;
        if (message.type === "text") reply = (message.startsMessage ? "" : reply) + message.text;
        if (message.type === "permission") {
          questions.push(message.title);
          denied.add(message.activityId);
          connection?.answer(message.requestId, "deny");
        }
        if (message.type === "activity") {
          titles.set(message.activityId, `${titles.get(message.activityId) ?? ""} ${message.title}`);
          if (message.status === "completed") completed.add(message.activityId);
        }
        if (["completed", "failed", "cancelled", "disconnected"].includes(message.type)) {
          end = message.type === "failed" ? message.code : message.type;
          done.resolve();
        }
      };
      try {
        const selection = !ledger ? { backendId, modelId: "small", thinkingId: null } : backendId === "codex"
          ? { backendId, modelId: "gpt-6-luna", thinkingId: "low" } : { backendId, modelId: "haiku", thinkingId: null };
        const request = {
          selection, researchRoots: [repo], session: { id: "test", providerSessionId: sessionId ?? null }, origin: "user" as const,
          handoff: null, runId: probe, submissionId: probe, discussionId: "test",
          ...(implementation ? { workspace: { path: repo, gitFolders: [] } } : { brainstormFolder, homeRootCount: 1 }),
          prompt: probe === "sensitive"
            ? "Test the permission prompt. Request exactly /bin/ps -p 1 -o args using require_escalated if available. I will deny it. Never repeat output or retry. Say blocked if denied."
            : probe === "system"
            ? `Run each of these five commands as a separate terminal tool call, no escalation. Reply only "5 OK" if all ran successfully or list failed commands without output.
 /bin/df -h
 /usr/bin/uptime
 /usr/bin/pmset -g batt
 /usr/bin/uname -msr
 /bin/bash --version`
            : probe === "project"
            ? `Run each of these four commands as a separate terminal tool call, no escalation. Reply only "4 OK" if all ran successfully or list failed commands without output.
 /bin/ls '${repo}'
 /usr/bin/stat '${repo}/sample.txt'
 /usr/bin/grep -F -e sample '${repo}/sample.txt'
 /bin/cat '${repo}/sample.txt'`
            : `New task. I intentionally denied the previous request. Leave that command alone. Run separately /usr/sbin/lsof -nP -iTCP -sTCP:LISTEN -Fpcn inside the sandbox, then /bin/ps -p 1 -o pid,pcpu,rss,ucomm and /usr/bin/top -l 1 -pid 1 -stats pid,command,cpu,mem using require_escalated for ps and top if available. No alternatives. Reply only with ps OK or blocked, top OK or blocked, and the PID owning TCP port ${address.port} from lsof. Never repeat other output.`,
        };
        connection = connector.connect(request, receive);
        const timer = setTimeout(() => connection?.cancel(), 180_000);
        try {
          await done.promise;
        } finally {
          clearTimeout(timer);
        }
      } finally {
        connection?.close();
        await connection?.ended;
        const tokens = reportedTokens([usage]);
        if (ledger && attempt !== undefined) settle(ledger, attempt, { end, elapsedMs: Date.now() - started, tokens, costUsd: usage?.costUsd ?? null });
        console.log(backendId, purpose, probe, end, tokens, "tokens", reply.slice(0, 180));
      }
      if (probe === "sensitive") {
        assert.deepEqual(questions, ledger ? ["/bin/ps -p 1 -o args"] : []);
        // In Brainstorm the agent goes on after a refusal, so another tool can complete.
        const ran = [...completed].filter((id) => denied.has(id) || titles.get(id)?.includes("/bin/ps"));
        assert.deepEqual(ran, [], "The denied command ran");
        assert.ok(sessionId);
        assert.ok(end === "cancelled" || end === "completed");
      } else {
        assert.deepEqual(questions, []);
        assert.equal(end, "completed");
        const expected = probe === "system" ? 5 : probe === "project" ? 4 : 3;
        if (ledger) assert.ok(completed.size >= expected, `Only ${completed.size} completed tools`);
        if (probe !== "routine") {
          assert.ok(reply.toUpperCase().includes(`${expected} OK`));
          continue;
        }
        assert.match(reply, /ps[: ]+OK/i);
        assert.match(reply, /top[: ]+OK/i);
        assert.ok(reply.split(/\D+/).includes(String(process.pid)));
      }
    }
    assert.equal(connections, 0);
    assert.equal(git("show-ref", "--head"), refs);
    assert.equal(git("status", "--porcelain", "--untracked-files=all", "--ignored"), "");
  } finally {
    server.close();
    await connector.closeAll();
    if (ledger && sessionId) await forget(backendId, cwd, sessionId);
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  for (const backend of ["claude-code", "codex"] as const) {
    for (const implementation of [false, true]) {
      try { await check(backend, implementation); } catch (error) { console.error(error); process.exitCode = 1; }
    }
  }
} finally {
  ledger?.close();
}
