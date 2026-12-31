import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import type { RunUsage } from "@octave/contracts";
import { aRunner, type Followed, type Said } from "../../agent-runner/test/places.ts";
import type { BackendId } from "../src/events.ts";
import { backendIds } from "../src/index.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { threadId } from "../test/steering/fake-codex.ts";
import { run as sampleRun } from "../test/support.ts";
import { forget, settle } from "./agents.ts";

// The program and the settings of a remote runner, on this Mac and without SSH, because a real agent in a container needs somebody
// who signs in. Each agent asks a question with a tool of Octave. A correction comes while it waits, and the connection goes meanwhile.
const { values } = parseArgs({ options: { rehearse: { type: "boolean" }, agent: { type: "string" } } });
const limit = 150_000;
const question = "May I use blue for the sample label?";
const prompt = `Call the Octave MCP tool request_decision exactly once with the exact question "${question}" and wait for its answer. Then reply with one short sentence that contains BLUE_OK if approved, or BLUE_DENIED if denied. Do not use other tools.`;
const correction = "Also add the word TABS at the end of your answer.";
const ledger = values.rehearse ? undefined : new Ledger(sharedLedger);

type Runner = Awaited<ReturnType<typeof aRunner>>;

const reminder = "Which word did your last reply end with? Reply with that word only.";
type Selection = { modelId: string; thinkingId: string | null };

async function playClaude({ agents }: Runner) {
  const agent = await agents.claude((text) => text.includes(question));
  const first = await agent.message(1);
  agent.takes(first);
  agent.init();
  await agent.callTool("octave", "request_decision", { question });
  const second = await agent.message(2);
  agent.folds(second);
  agent.says("BLUE_OK TABS");
  agent.result([first, second], 10);
  agent.idle();
  const next = await agents.claude((text) => text.includes(reminder));
  assert.equal(next.resumed, agent.sessionId);
  const last = await next.message(1);
  next.takes(last);
  next.init();
  next.says("TABS");
  next.result([last], 10);
  next.idle();
}

async function playCodex({ agents }: Runner) {
  agents.onAgent = (agent) => void ("loadsTools" in agent && (agent.loadsTools = true));
  const agent = await agents.codex((text) => text.includes(question));
  const start = await agent.started(1);
  agent.records(start);
  await agent.callTool("octave", "request_decision", { question });
  agent.records(await agent.steered(1));
  agent.says(start.turnId, "BLUE_OK TABS");
  agent.uses(start.turnId, 10);
  agent.completes(start.turnId);
  const next = await agents.codex((text) => text.includes(reminder));
  assert.equal(next.resumed, threadId);
  const last = await next.started(1);
  next.records(last);
  next.says(last.turnId, "TABS");
  next.uses(last.turnId, 10);
  next.completes(last.turnId);
}

const textOf = (said: Said[]) => said.flatMap((message) => (message.type === "text" ? [message.text] : [])).join("").trim();

async function check(backendId: BackendId, selection: Selection) {
  const runner = await aRunner({ kind: "implementation", isLive: !values.rehearse });
  let sessionId: string | undefined;

  /** One run, which counts before it starts. */
  async function turn(purpose: string, text: string, work: (followed: Followed, until: (type: string) => Promise<Said>) => Promise<void>) {
    const attempt = await ledger?.reserve(backendId, purpose, limit);
    const started = Date.now();
    let end = "error";
    const run = sampleRun({ runId: randomUUID(), submissionId: randomUUID(), connectionId: randomUUID(), selection: { backendId, ...selection }, session: { id: "session", providerSessionId: sessionId ?? null }, prompt: text });
    const followed = runner.start(run);
    const { said } = followed;
    const until = async (type: string) => {
      for (const last = Date.now() + 120_000; ; await wait(50)) {
        const found = said.find((message) => message.type === type);
        if (found) return found;
        const over = said.find((message) => ["failed", "disconnected", "cancelled", "paused"].includes(message.type));
        assert.ok(!over && Date.now() < last, `${backendId}: no ${type}. ${JSON.stringify(over ?? said.map((message) => message.type))}`);
      }
    };
    try {
      await work(followed, until);
      await until("completed");
      end = "completed";
      console.log(`       ${backendId} replied “${textOf(said)}”`);
      console.log(`       ${said.flatMap((message, index) => (message.type === "activity" || message.type === said[index - 1]?.type ? [] : [message.type])).join(", ")}`);
    } finally {
      sessionId ??= said.find((message) => message.type === "session")?.["providerSessionId"] as string | undefined;
      const usage = said.findLast((message) => message.type === "usage")?.["usage"] as RunUsage | undefined;
      const tokens = reportedTokens([usage]);
      // Names, codes and times, and no content.
      if (end === "error") console.log(readFileSync(join(dirname(runner.journal(run)), "log"), "utf8"));
      console.log(`       ${purpose}: ${end}, ${tokens ?? "unknown"} tokens`);
      if (ledger && attempt !== undefined) settle(ledger, attempt, { end, elapsedMs: Date.now() - started, tokens, costUsd: usage?.costUsd ?? null });
      followed.connection.close();
    }
    return said;
  }

  try {
    if (values.rehearse) void (backendId === "codex" ? playCodex : playClaude)(runner);
    const said = await turn("correction on a runner", prompt, async ({ said, connection }, until) => {
      const request = await until("permission");
      assert.equal(request["detail"], question);
      connection.steer("correction", correction);
      // It has left for the agent, and nobody follows for a while.
      await wait(2000);
      runner.disconnect();
      connection.answer(request["requestId"] as string, "allow");
      await wait(2000);
      assert.ok(!said.some(({ type }) => type === "completed"));
      runner.reconnect();
    });
    assert.match(textOf(said), /BLUE_OK.*TABS\W*$/s);
    assert.equal(said.filter(({ type }) => type === "permission").length, 1);
    assert.equal(said.filter(({ type }) => type === "steer-read").length, 1);
    assert.ok(said.findIndex(({ type }) => type === "steer-read") < said.findLastIndex(({ type }) => type === "text"));
    assert.match(textOf(await turn("the session goes on, on a runner", reminder, async () => {})), /^TABS\W*$/);
  } finally {
    if (ledger && sessionId) await forget(backendId, runner.project, sessionId);
    await runner.close();
  }
}

try {
  // The other one goes on when one fails, so that each says what it used.
  const agents = { "claude-code": { modelId: "haiku", thinkingId: null }, codex: { modelId: "gpt-6-luna", thinkingId: "low" } };
  const results = await Promise.allSettled(backendIds.filter((id) => (values.agent ?? id) === id).map((id) => check(id, agents[id])));
  for (const result of results) if (result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
} finally {
  ledger?.close();
}
