import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { installedAdapter } from "../../src/adapter.ts";
import { backendIds, type BackendId } from "../../src/events.ts";
import { startAgent } from "../../src/launch.ts";
import { defaultAllowance, Ledger, sharedLedger } from "../../src/ledger.ts";
import { providers } from "../../src/providers.ts";
import { forget } from "../agents.ts";
import { SteeringClient } from "./client.ts";
import { repeated, scenarios, sendAgain } from "./scenarios.ts";

// One small conversation with a real agent, sending messages while it works. It uses the subscription.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { purpose: { type: "string" }, tokens: { type: "string", default: "120000" }, seconds: { type: "string", default: "120" }, attempts: { type: "string", default: String(defaultAllowance.attemptsPerDay) } },
});
const backendId = positionals[0] as BackendId;
const name = positionals[1] ?? "";
const scenario = backendIds.includes(backendId) ? scenarios[backendId][name] : undefined;
if (!scenario || !values.purpose) {
  const choices = backendIds.map((id) => `${id} <${Object.keys(scenarios[id]).join(" | ")}>`).join("\n  ");
  console.error(`node packages/agent-acp/live/steering/run.ts <agent> <scenario> --purpose "why"\n  ${choices}\n\nThis uses your subscription. --attempts raises the number of live tests a day, if the person allowed it.`);
  process.exit(1);
}
const small = { "claude-code": { model: "haiku" }, codex: { model: "gpt-6-luna", thinking: "low" } }[backendId];
const provider = providers[backendId];
const tokenLimit = Number(values.tokens);

const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-")));
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "octave-live-work-")));
const tapFile = join(folder, "frames.jsonl");

/** The launch of Octave, with the tap in front of the same program that the adapter would choose. */
function start() {
  const command = installedAdapter(provider.packageName, import.meta.url);
  const fromAdapter = createRequire(realpathSync(command.args[0]!));
  const agent =
    backendId === "codex"
      ? [process.execPath, fromAdapter.resolve("@openai/codex/bin/codex.js")]
      : [createRequire(fromAdapter.resolve("@anthropic-ai/claude-agent-sdk")).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`)];
  return startAgent(provider, import.meta.url, cwd, {
    OCTAVE_TAP_COMMAND: JSON.stringify(agent),
    OCTAVE_TAP_FILE: tapFile,
    [backendId === "codex" ? "CODEX_PATH" : "CLAUDE_CODE_EXECUTABLE"]: join(import.meta.dirname, "tap.ts"),
  });
}

type Entry = { at: number; direction: string; frame: { type?: string; method?: string; modelUsage?: Record<string, Record<string, number>>; params?: { tokenUsage?: { total: { totalTokens: number } } } } };
const entries = () => {
  try {
    return readFileSync(tapFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Entry);
  } catch {
    return [];
  }
};
/** From the agent itself, because the adapter can leave out a part of it. */
function usedTokens() {
  const frames = entries().map(({ frame }) => frame);
  const models = frames.findLast(({ type }) => type === "result")?.modelUsage;
  if (models) return Object.values(models).reduce((sum, model) => sum + ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"].reduce((part, name) => part + (model[name] ?? 0), 0), 0);
  return frames.findLast(({ params }) => params?.tokenUsage)?.params?.tokenUsage?.total.totalTokens ?? null;
}

const ledger = new Ledger(sharedLedger, { ...defaultAllowance, attemptsPerDay: Number(values.attempts) });
const attempt = ledger.reserve(backendId, `steering ${name}: ${values.purpose}`, tokenLimit);
const startedAt = performance.now();
let end = "error";
let client: SteeringClient | undefined;
let sessionId: string | undefined;
let kill = () => {};
let wasKilled = false;
const openClient = async (known?: string) => {
  const adapter = start();
  kill = () => {
    wasKilled = true;
    process.kill(-adapter.pid!, "SIGKILL");
  };
  client = new SteeringClient(adapter, provider, cwd, ({ at, ...step }) => {
    console.log(String(at).padStart(6), JSON.stringify(step));
    if (client && (client.estimatedTokens > tokenLimit || client.isPlanUsedUp)) giveUp("limit");
  });
  await client.open({ ...small, ...(known !== undefined && { sessionId: known }) });
  await client.requireSubscription();
  return client;
};
let hasGivenUp = false;
function giveUp(reason: string) {
  if (hasGivenUp) return;
  hasGivenUp = true;
  end = reason;
  client?.stop();
  setTimeout(() => void client?.close(), 3000);
}
const deadline = setTimeout(() => giveUp("deadline"), Number(values.seconds) * 1000);

try {
  const first = await openClient();
  ({ sessionId } = first);
  await scenario(first, () => kill());
  await first.close();
  const again = repeated[backendId][name];
  if (!hasGivenUp && again !== undefined) {
    console.log("       a new adapter gets a known message again");
    await sendAgain(await openClient(sessionId), again);
  }
  if (!hasGivenUp) end = "completed";
} finally {
  clearTimeout(deadline);
  await client?.close();
  // A killed agent never says what it used, and the next one counts from zero.
  const tokens = wasKilled ? null : usedTokens();
  const costUsd = client?.steps.findLast((step) => step.type === "cost")?.usd ?? null;
  ledger.finish(attempt, { end, elapsedMs: Math.round(performance.now() - startedAt), tokens, costUsd });
  console.log(`\n${end}, ${tokens} tokens\n\nBetween adapter and agent:`);
  const [first] = entries();
  for (const { at, direction, frame } of entries()) console.log(String(at - first!.at).padStart(6), direction, JSON.stringify(frame));
  if (sessionId !== undefined) await forget(backendId, cwd, sessionId);
  console.log("today", ledger.today());
  ledger.close();
  for (const path of [folder, cwd]) rmSync(path, { recursive: true, force: true });
}
