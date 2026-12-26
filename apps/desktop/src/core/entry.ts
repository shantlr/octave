import { pathToFileURL } from "node:url";
import { isCompletionCommand, isImplementationRead, isReviewRead } from "@octave/contracts";
import { Core, downloadPrices, ScriptedAgent, StartupError, scenarios, type CoreOptions, type MemoryOptions } from "@octave/core";
import { createDiagnostics } from "@octave/core/diagnostics";
import type { MemoryAccess } from "../main/launch.ts";
import { createAgents } from "./agents.ts";
import type { AgentControl, AgentStats, CoreQuestion, CoreSettings, FromCore, ToCore } from "./protocol.ts";

const port = process.parentPort;
const send = (message: FromCore) => port.postMessage(message);

let running: { core: Core; record: ReturnType<typeof createDiagnostics>; agent: ScriptedAgent; agents: ReturnType<typeof createAgents>; allowAgentControl: boolean } | undefined;

port.on("message", ({ data }) => {
  const message = data as ToCore;
  if (message.type === "start") void start(message.settings);
  else if (message.type === "stop") stop();
  else if (message.type === "command") answer(message.id, message.command);
  else respond(message.id, () => control(message.control));
});

async function start(settings: CoreSettings) {
  const record = createDiagnostics(settings.logPath, settings);
  try {
    const scenario = scenarios[settings.scenario];
    const agent = new ScriptedAgent({ script: scenario.script, ...(settings.stepDelay !== undefined && { stepDelay: settings.stepDelay }) });
    // Never part of a build. Only a launcher for tests names one.
    const memoryPort = settings.memoryStandIn === undefined ? undefined : ((await import(/* @vite-ignore */ pathToFileURL(settings.memoryStandIn).href)) as { default: NonNullable<CoreOptions["memoryPort"]> }).default;
    const agents = createAgents(agent, settings, record, (quota) => core.observeQuota(quota));
    const core: Core = new Core({ databasePath: settings.databasePath, backupBeforeMigration: !!settings.backupBeforeMigration, implementationFolder: settings.implementationFolder, scenario, agent: agents.connector, record, onEvent: (event) => send({ type: "event", event }), ...(memoryPort && { memoryPort }), ...(settings.memory && { memory: memoryOptions(settings.memory) }), ...(settings.agents?.mode === "live" && { downloadPrices }) });
    agents.restoreQuotas(core.quotas);
    running = { core, record, agent, agents, allowAgentControl: settings.allowAgentControl };
    record("core.ready");
    send({ type: "ready" });
  } catch (error) {
    const code = error instanceof StartupError ? error.code : "unexpected";
    record("core.failed", { reason: code });
    send({ type: "failed", code });
  }
}

/** One request gets at most this much of the allowance. */
const tokensPerJob = 60_000;

const memoryOptions = ({ tokensPerDay }: MemoryAccess): MemoryOptions => ({ capture: true, ...(tokensPerDay !== undefined && { reconcile: { tokensPerDay, tokensPerJob: Math.min(tokensPerJob, tokensPerDay) } }) });

/** Shorter than the time after which the main process ends this one. */
const settleTime = 2000;

function stop() {
  if (!running) process.exit(0);
  const { core, record } = running;
  running = undefined;
  core.close();
  record("core.closed");
  void core.settle(settleTime).finally(() => process.exit(0));
}

function control(action: AgentControl): AgentStats {
  const { agent, agents, allowAgentControl } = getRunning();
  if (!allowAgentControl) throw new Error("Only a test can control the agent");
  if (action.type === "deliver") agent.deliver(action.runId);
  else if (action.type === "disconnect") agent.disconnect(action.runId);
  else if (action.type === "replay-last") agent.replayLast(action.runId);
  else if (action.type === "set-available") agent.setAvailable(action.backendId, action.isAvailable);
  else if (action.type === "set-next-draft") agent.setNextDraft(action.steps);
  return { ...agent.stats, ...agents.stats(), lastDraftPrompt: agent.lastDraftPrompt ?? null };
}

function answer(id: number, command: CoreQuestion) {
  if (!isReviewRead(command) && !isImplementationRead(command) && !isCompletionCommand(command)) return respond(id, () => getRunning().core.handle(command));
  // Asks Git, and must not hold up anything else.
  new Promise<(FromCore & { type: "result" })["result"]>((resolve) => resolve(isCompletionCommand(command) ? getRunning().core.complete(command) : isImplementationRead(command) ? getRunning().core.readImplementation(command) : getRunning().core.review.read(command))).then(
    (result) => send({ type: "result", id, result }),
    (error: unknown) => send({ type: "error", id, message: error instanceof Error ? error.message : "Unknown error" }),
  );
}

function getRunning() {
  if (!running) throw new Error("The core has not started");
  return running;
}

function respond(id: number, work: () => (FromCore & { type: "result" })["result"]) {
  try {
    send({ type: "result", id, result: work() });
  } catch (error) {
    send({ type: "error", id, message: error instanceof Error ? error.message : "Unknown error" });
  }
}
