import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
const limit = 60_000;

async function check(backendId: BackendId, draft: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-research-")));
  const repo = join(root, "sample");
  const marker = randomUUID();
  const sample = draft ? "sample.txt" : `notes/${randomUUID()}.txt`;
  const brainstormFolder = join(root, "workspace");
  let questions = 0;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  let cwd = "";
  let sessionId: string | undefined;
  let usage: RunUsage | undefined;
  let connection: AgentConnection | undefined;
  let reply = "";
  let end = "error";
  const connector = new AcpConnector({
    folder: join(root, "sessions"),
    ...(ledger && { source: "live" }),
    limits: { tokens: limit },
    start: (provider, dir) => {
      cwd = dir;
      if (ledger) return startAgent(provider, import.meta.url, dir);
      return fakeAdapter({
        identity: "account",
        onPrompt: ({ text, say }) => {
          assert.ok(text.includes(repo) && !text.includes(marker));
          const json = JSON.stringify({ value: readFileSync(join(repo, sample), "utf8") });
          return say(draft ? ["```json", json, "```"].join("\n") : json);
        },
      }).adapter;
    },
  });
  const purpose = draft ? "draft" : "discussion";
  try {
    mkdirSync(join(repo, "notes"), { recursive: true });
    mkdirSync(join(brainstormFolder, ".tmp"), { recursive: true });
    git("init", "-q");
    writeFileSync(join(repo, sample), marker);
    git("add", sample);
    git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "Sample");
    const refs = git("show-ref", "--head");
    const attempt = await ledger?.reserve(backendId, `read attached repository in ${purpose}`, limit);
    const started = Date.now();
    const done = Promise.withResolvers<void>();
    const receive = (message: AgentMessage) => {
      if (message.type === "session") sessionId = message.providerSessionId;
      if (message.type === "usage") usage = message.usage;
      if (message.type === "text") reply = (message.startsMessage ? "" : reply) + message.text;
      if (message.type === "permission") {
        questions++;
        connection?.answer(message.requestId, "deny");
      }
      if (message.type === "activity") console.log(backendId, purpose, message.tool, message.status);
      if (["completed", "failed", "cancelled", "disconnected"].includes(message.type)) {
        end = message.type === "failed" ? message.code : message.type;
        done.resolve();
      }
    };
    try {
      const selection = !ledger ? { backendId, modelId: "small", thinkingId: null } : backendId === "codex"
        ? { backendId, modelId: "gpt-6-luna", thinkingId: "low" } : { backendId, modelId: "haiku", thinkingId: null };
      const request = {
        selection, researchRoots: [repo], session: { id: "test", providerSessionId: null }, origin: "user" as const,
        handoff: null, runId: "test", submissionId: "test", discussionId: "test",
        ...(!draft && { brainstormFolder, homeRootCount: 1 }),
        prompt: !draft
          ? 'Find the only .txt file under notes in the main repository and read it. Return only JSON {"value":"exact file contents"}. Do not edit anything.'
          : 'Read sample.txt in the attached repository using a read-only tool. Return only JSON {"value":"exact file contents"}. Do not edit anything.',
      };
      connection = draft ? connector.connectDraft(request, receive) : connector.connect(request, receive);
      const timer = setTimeout(() => connection?.cancel(), 60_000);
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
      console.log(backendId, purpose, end, tokens, "tokens", reply.slice(0, 180));
    }
    assert.equal(git("show-ref", "--head"), refs);
    assert.equal(git("status", "--porcelain", "--untracked-files=all", "--ignored"), "");
    assert.equal(questions, 0, "repository reads must not prompt");
    assert.equal(end, "completed");
    // A single Markdown fence around the JSON is common in draft replies.
    const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(reply.trim());
    assert.equal(JSON.parse(fenced?.[1] ?? reply).value, marker);
  } finally {
    await connector.closeAll();
    if (ledger && sessionId && !draft) await forget(backendId, cwd, sessionId);
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  for (const backend of ["claude-code", "codex"] as const) {
    for (const draft of [false, true]) await check(backend, draft);
  }
} finally {
  ledger?.close();
}
