import { Core, downloadPrices, ScriptedAgent, StartupError, scenarios } from "@octave/core";
import { createDiagnostics } from "@octave/core/diagnostics";
import { createAgents } from "./agents.ts";
import type { AgentControl, AgentStats, CoreSettings, FromCore, ToCore } from "./protocol.ts";

const port = process.parentPort;
const send = (message: FromCore) => port.postMessage(message);

let running: { core: Core; record: ReturnType<typeof createDiagnostics>; agent: ScriptedAgent; agents: ReturnType<typeof createAgents>; allowAgentControl: boolean } | undefined;

port.on("message", ({ data }) => {
  const message = data as ToCore;
  if (message.type === "start") start(message.settings);
  else if (message.type === "stop") stop();
  else if (message.type === "command") respond(message.id, () => getRunning().core.handle(message.command));
  else respond(message.id, () => control(message.control));
});

function start(settings: CoreSettings) {
  const record = createDiagnostics(settings.logPath, settings);
  try {
    const scenario = scenarios[settings.scenario];
    const agent = new ScriptedAgent({ script: scenario.script, ...(settings.stepDelay !== undefined && { stepDelay: settings.stepDelay }) });
    const agents = createAgents(agent, settings, record, (quota) => core.observeQuota(quota));
    const core: Core = new Core({ databasePath: settings.databasePath, scenario, agent: agents.connector, record, onEvent: (event) => send({ type: "event", event }), ...(settings.agents?.mode === "live" && { downloadPrices }) });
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

function stop() {
  running?.core.close();
  running?.record("core.closed");
  process.exit(0);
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
