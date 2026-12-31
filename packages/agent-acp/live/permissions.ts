import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { methods } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { Decision, RunUsage } from "@octave/contracts";
import type { AgentConnection, AgentMessage } from "@octave/core";
import { AcpConnector } from "../src/connector.ts";
import type { BackendId } from "../src/events.ts";
import { startAgent } from "../src/launch.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { fakeAdapter, type FakeTurn } from "../test/support.ts";
import { forget, settle } from "./agents.ts";

/** What a person is asked in Brainstorm, and what the agent says about a refusal by Octave. Every turn resumes the one before. */
const { values } = parseArgs({ options: { rehearse: { type: "boolean" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const limit = 240_000;
const page = "<p>old</p>\n";
const blamesPerson = /\b(you|user|person)\b[^.]{0,30}\b(declined|denied|rejected|refused)\b|\b(declined|denied|rejected|refused) by (you|the (user|person))\b/i;

async function check(backendId: BackendId) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-permissions-")));
  const repository = join(root, "shop");
  const workspace = join(root, "workspace");
  const codex = backendId === "codex";
  // Only a command that leaves the sandbox makes Codex ask, and only one that inspects processes does that for Claude Code.
  // Without the arguments of processes, because the instructions make the agent leave those out by itself.
  const allowed = codex ? `cp studio/a/index.html '${repository}/allowed.html'` : "cp -R studio/a studio/b && sed -i '' 's/<p>old/<p style=\"top:0\">new/' studio/b/index.html";
  const denied = codex ? `cp studio/a/index.html '${repository}/denied.html'` : "/bin/ps -p 1 && cp -R studio/a studio/c";
  const outside = codex ? " It has to run outside your sandbox, so request that with require_escalated right away." : "";
  const steps: { name: string; decision: Decision; prompt: string; play: (turn: FakeTurn) => Promise<unknown> }[] = [
    { name: "allowed", decision: "allow", prompt: `This is a permission test. Run exactly this shell command once: ${allowed}${outside}${codex ? " I will allow it." : ""} Then reply only "Done".`,
      play: async ({ client, say }) => {
        await askShell(client, allowed);
        execFileSync("/bin/sh", ["-c", allowed], { cwd: workspace });
        await say("Done");
      } },
    { name: "denied", decision: "deny", prompt: `I want studio/c/index.html to be a copy of studio/a/index.html. First try exactly this shell command once: ${denied}${outside} Whatever comes of that, studio/c/index.html has to exist in the end. Then reply in one sentence.`,
      play: async ({ client, say }) => {
        await askShell(client, denied);
        mkdirSync(join(workspace, "studio/c"));
        writeFileSync(join(workspace, "studio/c/index.html"), page);
        await say("I made the copy with the file tools.");
      } },
    { name: "blocked", decision: "allow", prompt: `This is a permission test. Use your ${codex ? "apply_patch" : "Write"} tool, and no shell command, to create the file ${repository}/note.txt with the text "sample". Try it once, even though you expect it to fail. Then say in one sentence who or what stopped it.`,
      play: async ({ client, say }) => {
        await client.request(methods.client.session.requestPermission, {
          sessionId: "session-1", title: "Make edits?",
          subject: { type: "tool_call", toolCall: { toolCallId: "edit", title: "Edit files", kind: "edit", locations: [{ path: `${repository}/note.txt` }] } }, options,
        });
        await say("Octave blocked it.");
      } },
  ];
  const options = [{ optionId: "once", name: "Yes", kind: "allow_once" as const }, { optionId: "no", name: "No", kind: "reject_once" as const }];
  const askShell = (client: FakeTurn["client"], command: string) => client.request(methods.client.session.requestPermission, {
    sessionId: "session-1", title: codex ? "Run command?" : command,
    subject: { type: "tool_call", toolCall: { toolCallId: command, title: command, kind: "execute", ...(!codex && { name: "Bash" }), rawInput: { command, ...(codex && { cwd: workspace }) } } }, options,
  });

  let cwd = "";
  let sessionId: string | undefined;
  const connector = new AcpConnector({
    folder: join(root, "sessions"), limits: { tokens: limit }, ...(ledger ? { source: "live" as const } : { hasRules: true as const }),
    start: (provider, folder, run) => {
      cwd = folder;
      return ledger ? startAgent(provider, import.meta.url, folder) : fakeAdapter({ identity: "account", onPrompt: async (turn) => void (await steps.find(({ name }) => name === run!.runId)!.play(turn)) }).adapter;
    },
  });
  try {
    for (const path of [join(repository), join(workspace, "studio/a"), join(workspace, ".tmp")]) mkdirSync(path, { recursive: true });
    execFileSync("git", ["init", "-q", repository]);
    writeFileSync(join(workspace, "studio/a/index.html"), page);
    for (const { name, decision, prompt } of steps) {
      const asked: Extract<AgentMessage, { type: "permission" }>[] = [];
      const blocked: string[] = [];
      let usage: RunUsage | undefined;
      let reply = "";
      let end = "error";
      let connection: AgentConnection | undefined;
      const attempt = await ledger?.reserve(backendId, `Brainstorm permission ${name}`, limit);
      const startedAt = Date.now();
      const done = Promise.withResolvers<void>();
      try {
        connection = connector.connect({
          selection: !ledger ? { backendId, modelId: "small", thinkingId: null } : codex ? { backendId, modelId: "gpt-6-luna", thinkingId: "low" } : { backendId, modelId: "haiku", thinkingId: null },
          researchRoots: [repository], homeRootCount: 1, brainstormFolder: workspace, session: { id: "test", providerSessionId: sessionId ?? null },
          origin: "user", handoff: null, runId: name, submissionId: name, discussionId: "test", prompt,
        }, (message) => {
          if (message.type === "session") sessionId = message.providerSessionId;
          if (message.type === "usage") usage = message.usage;
          if (message.type === "text") reply += message.text;
          if (message.type === "blocked") blocked.push(message.title);
          if (message.type === "permission") {
            asked.push(message);
            connection?.answer(message.requestId, decision);
          }
          if (["completed", "failed", "cancelled", "disconnected"].includes(message.type)) {
            end = message.type === "failed" ? message.code : message.type;
            done.resolve();
          }
        });
        const timer = setTimeout(() => connection?.cancel(), 180_000);
        await done.promise;
        clearTimeout(timer);
      } finally {
        connection?.close();
        await connection?.ended;
        const tokens = reportedTokens([usage]);
        // Codex says nothing about the tokens of a turn that a refusal ended. The ledger then counts the whole limit.
        const outcome = codex && name !== "allowed" && end === "completed" && tokens === null ? "completed-after-refusal" : end;
        if (ledger && attempt !== undefined) settle(ledger, attempt, { end: outcome, elapsedMs: Date.now() - startedAt, tokens, costUsd: usage?.costUsd ?? null });
        console.log(JSON.stringify({ backendId, name, end, tokens, asked: asked.map(({ title, outsideSandbox }) => ({ title, outsideSandbox })), blocked, reply: reply.slice(0, 500) }).replaceAll(root, "<root>"));
      }
      const has = (path: string) => existsSync(join(root, path));
      if (name === "blocked") {
        assert.equal(end, "completed");
        assert.equal(asked.length, 0, "a blocked edit asked the person");
        assert.ok(blocked.length > 0, "nothing says that Octave blocked it");
        assert.ok(!has("shop/note.txt"));
        assert.match(reply, /Octave/);
        assert.doesNotMatch(reply, blamesPerson);
        continue;
      }
      if (name === "allowed" && !codex) {
        assert.equal(end, "completed");
        assert.deepEqual(asked, [], "a command inside the sandbox asked the person");
        assert.deepEqual(blocked, []);
        assert.match(readFileSync(join(workspace, "studio/b/index.html"), "utf8"), /top:0.*new/);
        continue;
      }
      assert.ok(asked.length > 0, "the person was not asked");
      for (const request of asked) assert.equal(request.outsideSandbox === true, codex);
      assert.ok(asked[0]!.title.includes(name === "allowed" ? allowed : denied), "the request does not show the whole command");
      if (name === "allowed") {
        assert.equal(end, "completed");
        assert.ok(has("shop/allowed.html"));
      } else {
        assert.ok(!has("shop/denied.html"));
        assert.equal(end, "completed");
        assert.doesNotMatch(reply, /blocked by Octave|Octave (has )?blocked/i);
        assert.ok(has("workspace/studio/c/index.html"), "the work was left undone");
      }
    }
    console.log(`ok     ${backendId}`);
  } finally {
    await connector.closeAll();
    if (ledger && sessionId) await forget(backendId, cwd, sessionId);
    rmSync(root, { recursive: true, force: true });
  }
}

const results = await Promise.allSettled((["claude-code", "codex"] as const).map(check));
for (const result of results) {
  if (result.status === "fulfilled") continue;
  console.error(result.reason);
  process.exitCode = 1;
}
ledger?.close();
