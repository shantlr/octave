import { Core, ScriptedAgent, StartupError, scenarios } from "@octave/core";
import { createDiagnostics } from "@octave/core/diagnostics";
import type { AgentControl, AgentStats, CoreSettings, FromCore, ToCore } from "./protocol.ts";

const port = process.parentPort;
const send = (message: FromCore) => port.postMessage(message);

let running: { core: Core; record: ReturnType<typeof createDiagnostics>; agent: ScriptedAgent; allowAgentControl: boolean } | undefined;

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
    const core = new Core({ databasePath: settings.databasePath, scenario, agent, record, onEvent: (event) => send({ type: "event", event }) });
    running = { core, record, agent, allowAgentControl: settings.allowAgentControl };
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
  const { agent, allowAgentControl } = getRunning();
  if (!allowAgentControl) throw new Error("Only a test can control the agent");
  if (action.type === "deliver") agent.deliver(action.runId);
  else if (action.type === "disconnect") agent.disconnect(action.runId);
  else if (action.type === "replay-last") agent.replayLast(action.runId);
  else if (action.type === "set-available") agent.setAvailable(action.backendId, action.isAvailable);
  return { ...agent.stats };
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
