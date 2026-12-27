import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { briefSections, type DecisionRecord, type RunUsage } from "@octave/contracts";
import type { AgentMessage } from "@octave/core";
import { buildDraftInput, renderDraftPrompt } from "../../core/src/brief/input.ts";
import { readProposal } from "../../core/src/brief/proposal.ts";
import { AcpConnector } from "../src/connector.ts";
import { settle } from "./agents.ts";
import { briefScenarios } from "./brief-scenarios.ts";
import { Ledger, reportedTokens, sharedLedger } from "../src/ledger.ts";
import { sanitize, tap, writeRecording, type Frame } from "../src/recording.ts";
import { startAgent } from "../src/launch.ts";

/** One draft of a brief by the real Claude Code, from a made-up discussion. Counted before it is sent. `--save` keeps the first scenario as the recording that a demonstration plays. */
const { values, positionals } = parseArgs({ allowPositionals: true, options: { save: { type: "boolean", default: false }, model: { type: "string", default: "haiku" } } });
const name = positionals[0] ?? "settled";
const scenario = briefScenarios[name];
if (!scenario || (values.save && name !== "settled")) {
  console.error(`pnpm live:brief <${Object.keys(briefScenarios).join(" | ")}> [--model haiku]\n--save works with "settled" only. This uses your subscription.`);
  process.exit(1);
}
const tokenLimit = 60_000;
const discussionId = "discussion";
const messages = scenario.said.map((text, index) => ({ id: `entry-${index + 1}`, discussionId, runId: `run-${Math.floor(index / 2)}`, role: index % 2 === 0 ? ("user" as const) : ("agent" as const), text, runStatus: "completed" as const }));
const decision = (id: string, text: string, sourceEntryId: string | null): DecisionRecord => ({ id, discussionId, sourceEntryId, text, rationale: "", status: "active" });
const excluded = (scenario.excluded ?? []).map(({ text, message }, index) => decision(`excluded-${index}`, text, `entry-${message}`));
const decisions = [...(scenario.decisions ?? []).map((text, index) => decision(`kept-${index}`, text, null)), ...excluded];

const { input } = buildDraftInput({ discussionId, decisions, messages, notes: [], excludedDecisionIds: excluded.map(({ id }) => id) });
const prompt = renderDraftPrompt(input, true);
if (scenario.absent?.some((word) => prompt.includes(word))) throw new Error("Something that has to stay out is in the request, so nothing was sent");
console.log(`${name}: ${input.sources.length} records, ${prompt.length} characters, left out ${JSON.stringify(input.omitted)}`);

const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-brief-")));
const ledger = new Ledger(sharedLedger);
const frames: Frame[] = [];
let cwd = "";
const connector = new AcpConnector({
  folder,
  source: "live",
  limits: { tokens: tokenLimit },
  start: (provider, own) => {
    cwd = own;
    const adapter = startAgent(provider, import.meta.url, own);
    return { ...adapter, stream: tap(adapter.stream, frames) };
  },
});

try {
  const selection = { backendId: "claude-code", modelId: values.model, thinkingId: null };
  const attempt = await ledger.reserve(selection.backendId, `brief: ${name}`, tokenLimit);
  const startedAt = performance.now();
  let reply = "";
  let usage: RunUsage | undefined;
  let model: unknown;
  let others = 0;
  const end = await new Promise<AgentMessage>((resolve) => {
    const connection = connector.connectDraft({ runId: `live-${attempt}`, discussionId, submissionId: `live-${attempt}`, prompt, origin: "user", selection, session: { id: "live", providerSessionId: null }, handoff: null }, (message) => {
      if (message.type === "text") {
        if (message.startsMessage) reply = "";
        reply += message.text;
        if (scenario.cancelAfter !== undefined && reply.length >= scenario.cancelAfter) connection.cancel();
      }
      else if (message.type === "usage") ({ usage } = message);
      else if (message.type === "session") model = message.effective;
      else if (message.type === "activity" || message.type === "permission") others += 1;
      else if (["completed", "cancelled", "failed", "disconnected"].includes(message.type)) {
        clearTimeout(deadline);
        resolve(message);
      }
    });
    const deadline = setTimeout(() => connection.cancel(), 60_000);
  });
  const elapsedMs = Math.round(performance.now() - startedAt);
  settle(ledger, attempt, { end: end.type === "failed" ? end.code : end.type, elapsedMs, tokens: reportedTokens([usage]), costUsd: usage?.costUsd ?? null });

  const check = (what: string, isTrue: boolean) => {
    console.log(`${isTrue ? "ok  " : "FAIL"} ${what}`);
    if (!isTrue) process.exitCode = 1;
  };
  console.log(`end    ${JSON.stringify(end)}, ${elapsedMs} ms, ${others} tool calls`);
  console.log(`model  ${JSON.stringify(model)}`);
  console.log(`usage  ${JSON.stringify(usage)}`);

  if (scenario.cancelAfter !== undefined) check("it stopped", end.type === "cancelled");
  else {
    const read = readProposal(reply, input);
    check("the reply is a brief", end.type === "completed" && read.status === "ready");
    if (read.status === "failed") console.log(`${read.failure} (${read.detail})\n${reply}`);
    else {
      for (const section of briefSections) for (const { text, references } of read.proposal[section]) console.log(`     ${section.padEnd(16)} ${text}  [${references.map(({ id }) => id).join(", ")}]`);
      check("every source exists", read.droppedItems === 0);
      for (const [what, test] of Object.entries(scenario.checks)) check(what, test(read.proposal));
    }
  }
  if (values.save && !process.exitCode) {
    const version = /"version":"([^"]+)"/.exec(JSON.stringify(frames.find(({ message }) => "result" in message && JSON.stringify(message).includes("protocolVersion"))))?.[1] ?? "unknown";
    const recordings = join(import.meta.dirname, "..", "recordings");
    mkdirSync(recordings, { recursive: true });
    writeFileSync(join(recordings, "claude-code-brief.jsonl"), writeRecording({ manifest: { backendId: "claude-code", adapterVersion: version, protocolVersion: 2, scenario: "brief", recordedOn: new Date().toISOString().slice(0, 10), isComplete: true }, frames: sanitize(frames, cwd) }));
    console.log("saved  claude-code-brief.jsonl");
  }
  console.log("today ", ledger.today());
} finally {
  await connector.closeAll();
  ledger.close();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
