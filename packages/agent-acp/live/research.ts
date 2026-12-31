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

/** Both agents read an attached repository, and Claude Code uses the web in a discussion. `--only repository` or `--only web` does one. */
const { values } = parseArgs({ options: { rehearse: { type: "boolean" }, only: { type: "string" } } });
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);
const limit = 120_000;
const webLimit = 200_000;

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

/** Claude Code opens a page and searches, by itself and through its helper. Another page fails. */
async function checkWeb() {
  const backendId = "claude-code";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-web-")));
  const brainstormFolder = join(root, "workspace");
  mkdirSync(join(brainstormFolder, ".tmp"), { recursive: true });
  let providerSessionId: string | null = null;
  const connector = new AcpConnector({
    folder: join(root, "sessions"),
    ...(ledger && { source: "live" }),
    limits: { tokens: webLimit },
    start: (provider, dir) => ledger ? startAgent(provider, import.meta.url, dir) : fakeAdapter({ identity: "account", onPrompt: ({ say }) => say("Example Domain, basil, failed") }).adapter,
  });
  // One tool for each message, and no word of the page. With both in one message, Claude Code answered from the search alone.
  const steps = [
    { name: "a page in a new discussion", tools: ["WebFetch"], expected: /example domain/i,
      prompt: "Use WebFetch to open https://example.com and tell me the heading of the page in one short sentence." },
    { name: "a search in the continued one", tools: ["WebSearch"], expected: /basil/i,
      prompt: "Use WebSearch once to find out to which plant family basil belongs. Answer in one short sentence." },
    { name: "its helper, and a page that fails", tools: ["WebSearch", "WebFetch"], helper: "researcher", expected: /failed/i,
      prompt: "Start the researcher helper once with the Agent tool. Give it this task: use WebSearch once for the native region of basil, then use WebFetch to open https://example.com, and report both. Wait for its report. Then use WebFetch yourself to open https://octave.invalid/, which does not exist. Go on without it, and reply with one line of the report and the word failed if that page failed." },
  ];
  try {
    for (const { name, tools, helper, expected, prompt } of steps) {
      const attempt = await ledger?.reserve(backendId, `web: ${name}`, webLimit);
      const started = Date.now();
      const done = Promise.withResolvers<void>();
      const questions: string[] = [];
      const activities = new Map<string, string>();
      const helpers: string[] = [];
      let usage: RunUsage | undefined;
      let reply = "";
      let end = "error";
      const connection: AgentConnection = connector.connect({
        selection: { backendId, modelId: ledger ? "haiku" : "small", thinkingId: null }, session: { id: "test", providerSessionId }, origin: "user",
        handoff: null, runId: name, submissionId: name, discussionId: "web", brainstormFolder, homeRootCount: 0, prompt,
      }, (message) => {
        if (message.type === "session") ({ providerSessionId } = message);
        if (message.type === "usage") usage = message.usage;
        if (message.type === "text") reply = (message.startsMessage ? "" : reply) + message.text;
        if (message.type === "activity") activities.set(message.activityId, `${message.tool} ${message.status} ${message.title}`);
        if (message.type === "native" && message.name === "subagent_update") {
          const { description } = message.payload as { description?: string };
          if (description) helpers.push(description);
        }
        if (message.type === "permission") {
          questions.push(message.title);
          connection.answer(message.requestId, "deny");
        }
        if (["completed", "failed", "cancelled", "disconnected"].includes(message.type)) {
          end = message.type === "failed" ? message.code : message.type;
          done.resolve();
        }
      });
      const timer = setTimeout(() => connection.cancel(), 150_000);
      await done.promise;
      clearTimeout(timer);
      connection.close();
      await connection.ended;
      const tokens = reportedTokens([usage]);
      if (ledger && attempt !== undefined) settle(ledger, attempt, { end, elapsedMs: Date.now() - started, tokens, costUsd: usage?.costUsd ?? null });
      console.log(backendId, `web, ${name}:`, end, tokens, "tokens", JSON.stringify(reply.slice(0, 180)), [...activities.values()], "helpers", helpers);
      assert.deepEqual(questions, [], "the web must not prompt");
      assert.equal(end, "completed");
      assert.match(reply, expected);
      if (ledger && helper) assert.ok(helpers.includes(helper), `${helper} did not start`);
      if (ledger) for (const tool of tools) assert.ok([...activities.values()].some((activity) => activity.startsWith(tool)), `${tool} is missing in the activity`);
    }
  } finally {
    await connector.closeAll();
    if (ledger && providerSessionId) await forget(backendId, brainstormFolder, providerSessionId);
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  if (values.only !== "repository") await checkWeb();
  if (values.only !== "web") for (const backend of ["claude-code", "codex"] as const) {
    for (const draft of [false, true]) await check(backend, draft);
  }
} finally {
  ledger?.close();
}
