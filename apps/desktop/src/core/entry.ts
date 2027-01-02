import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isCommitsCommand, isCompletionCommand, isFeatureCommand, isImplementationRead, isReviewRead } from "@octave/contracts";
import { Core, defaultRunnerFolder, downloadPrices, RunnerSetup, ScriptedAgent, SshCommands, sshDiscussions, StartupError, scenarios, type StartupStage } from "@octave/core";
import type { RunnerStorage, RunnerStorageAnswer } from "@octave/contracts";
import { createDiagnostics } from "@octave/core/diagnostics";
import { cleanAttachments, createAgents, isReadable, listAttachments, readAttachment, readRuntime, supervise, sweepJournals } from "@octave/agent-runner";
import type { AgentControl, AgentStats, CoreQuestion, CoreSettings, FromCore, SetupScript, ToCore } from "./protocol.ts";

const setup = new RunnerSetup();
const clients = new Map<string, SshCommands>();
let sshConfig: string | undefined;
/** `storage` only matters for sessions, and each one keeps the folder that it began in. The programs are where the setting says now. */
async function runner(id: string, enabledOnly = true, storage: string | null = null) {
  const host = getRunning().core.runnerHost(id, enabledOnly);
  if (!host) return undefined;
  const programs = getRunning().core.runnerStorage(id);
  const key = JSON.stringify([host, storage, programs]);
  const existing = clients.get(key);
  if (existing) return existing;
  const [source, runtime] = await Promise.all([
    readFile(join(import.meta.dirname, "worker.py"), "utf8"),
    readRuntime(join(import.meta.dirname, "runner.js"), join(import.meta.dirname, "runner-lock.json"), join(import.meta.dirname, "patches")),
  ]);
  const client = new SshCommands(host, source, { config: sshConfig, storage, programs, runtime });
  clients.set(key, client);
  return client;
}

const port = process.parentPort;
const send = (message: FromCore) => port.postMessage(message);

let running: { startBackground: () => void; quotaChecks: AbortController; core: Core; record: ReturnType<typeof createDiagnostics>; agent: ScriptedAgent; agents: ReturnType<typeof createAgents>; allowAgentControl: boolean } | undefined;

port.on("message", ({ data }) => {
  const message = data as ToCore;
  if (message.type === "start") void start(message.settings);
  else if (message.type === "stop") stop();
  else if (message.type === "background") running?.startBackground();
  else if (message.type === "command") answer(message.id, message.command);
  else if (message.type === "studio") respond(message.id, () => getRunning().core.studioPreview(message.revisionId, message.digest, message.path));
  else respond(message.id, () => control(message.control));
});

async function start(settings: CoreSettings) {
  sshConfig = settings.sshConfig;
  let record: ReturnType<typeof createDiagnostics> = () => {};
  let step = 0;
  let current: { stage: StartupStage; startedAt: number } | undefined;
  const onProgress = (stage: StartupStage | undefined) => {
    if (current?.stage !== stage) {
      const now = performance.now();
      if (current) record("startup.stage", { reason: current.stage, durationMs: Math.round(now - current.startedAt) });
      current = stage && { stage, startedAt: now };
    }
    if (stage) send({ type: "progress", stage, step: ++step });
  };
  try {
    record = createDiagnostics(settings.logPath, settings);
    const data = dirname(settings.databasePath);
    const scenario = scenarios[settings.scenario];
    const agent = new ScriptedAgent({ script: scenario.script, ...(settings.stepDelay !== undefined && { stepDelay: settings.stepDelay }) });
    const agents = createAgents(agent, settings, record, { onQuota: (quota) => core.observeQuota(quota) });
    const prompts = supervise(agents.connector, settings, agents, join(import.meta.dirname, "runner.js"));
    let attachments: string[] = [];
    try {
      attachments = listAttachments(data);
    } catch {
      // Then nothing of it is cleaned up this time.
    }
    const stats = agents.stats;
    agents.stats = () => {
      const current = stats();
      return { ...current, prompts: current.prompts + prompts() };
    };
    const discussionRunners = sshDiscussions(async place => {
      // Disabling a machine affects new discussions only.
      const client = await runner(place.runner, false, place.storage);
      if (!client) throw Error("Runner unavailable");
      return client;
    }, (file) => readAttachment(data, file));
    const core: Core = Core.open({ onProgress, databasePath: settings.databasePath, backupBeforeMigration: !!settings.backupBeforeMigration, attachments: { isReadable: (file) => isReadable(data, file), remove: (ids, referenced) => cleanAttachments(data, ids, referenced) }, implementationFolder: settings.implementationFolder, projectsFolder: join(dirname(settings.databasePath), "..", "projects"), scenario, agent: agents.connector, record, onEvent: (event) => send({ type: "event", event }), ...(settings.memory && { memory: { defaults: settings.memory } }), ...(settings.agents?.mode === "live" && { downloadPrices }), ...((settings.agents?.mode === "live" || sshConfig !== undefined) && { discussionRunners }) });
    core.recover();
    onProgress(undefined);
    const quotaChecks = new AbortController();
    /** What nobody waits for. Each part can fail on its own, and then waits for the next start. */
    let isInBackground = false;
    const startBackground = () => {
      if (isInBackground) return;
      isInBackground = true;
      const attempt = (name: string, work: () => void) => {
        try {
          work();
        } catch {
          record("startup.background-failed", { reason: name });
        }
      };
      core.startBackground();
      attempt("quotas", () => agents.startQuotas(core.quotas, quotaChecks.signal));
      attempt("attachments", () => {
        if (cleanAttachments(data, attachments.splice(0), () => core.referencedAttachments()).length > 0) throw new Error("Some files are left for the next start");
      });
      attempt("journals", () => sweepJournals(settings.databasePath));
    };
    running = { startBackground, quotaChecks, core, record, agent, agents, allowAgentControl: settings.allowAgentControl };
    record("core.ready");
    send({ type: "ready" });
  } catch (error) {
    const code = error instanceof StartupError ? error.code : "unexpected";
    record("core.failed", { reason: code });
    send({ type: "failed", code });
  }
}

/** Shorter than the time after which the main process ends this one. */
const settleTime = 2000;

function stop() {
  setup.close();
  if (!running) process.exit(0);
  const { core, record } = running;
  running.quotaChecks.abort();
  running = undefined;
  core.close();
  record("core.closed");
  void core.settle(settleTime).finally(() => process.exit(0));
}

let simulated: SetupScript | undefined;

/** The setting changes only after the runner has said that the folder works. */
async function runnerStorage(command: Extract<CoreQuestion, { type: "runner.storage" | "runner.save-storage" }>): Promise<RunnerStorage | RunnerStorageAnswer | null> {
  const script = simulated?.id === command.id ? simulated.storage : undefined;
  try {
    const client = script ? undefined : await runner(command.id);
    if (command.type === "runner.storage") {
      const storage = script ? script.now : (await client?.storage(getRunning().core.runnerStorage(command.id))) ?? null;
      // Whoever looks at what is left should not have to wait for the next occasion.
      if (!script && storage?.oldPrograms?.some(({ reason }) => reason === "soon" || reason === "copy" || reason === "delete")) getRunning().core.tidyRunner(command.id);
      return storage;
    }
    const answer = script ? script.answers[command.folder] : await client?.chooseStorage(command.folder);
    if (!answer) return { status: "rejected", reason: "offline" };
    if (answer.status === "accepted") {
      const { folder } = answer.storage;
      getRunning().core.saveRunnerStorage(command.id, folder === defaultRunnerFolder ? null : folder);
      if (script) script.now = answer.storage;
    }
    return answer;
  } catch {
    return command.type === "runner.storage" ? null : { status: "rejected", reason: "offline" };
  }
}

function control(action: AgentControl): AgentStats {
  const { agent, agents, allowAgentControl } = getRunning();
  if (!allowAgentControl) throw new Error("Only a test can control the agent");
  if (action.type === "runner-script") simulated = action;
  if (action.type === "deliver") agent.deliver(action.runId);
  else if (action.type === "disconnect") agent.disconnect(action.runId);
  else if (action.type === "replay-last") agent.replayLast(action.runId);
  else if (action.type === "set-available") agent.setAvailable(action.backendId, action.isAvailable);
  else if (action.type === "octie-steps") agent.setOctieSteps(action.runId,action.steps);
  else if (action.type === "set-next-draft") agent.setNextDraft(action.steps);
  return { ...agent.stats, ...agents.stats(), lastDraftRun: agent.lastDraftRun ?? null, lastDraftPrompt: agent.lastDraftPrompt ?? null };
}

function answer(id: number, command: CoreQuestion) {
  if (command.type === "storage.inspect" || command.type === "storage.cleanup") {
    const { core } = getRunning();
    void (command.type === "storage.cleanup" ? core.cleanUpStorage() : core.storage()).then(
      result => send({ type: "result", id, result }),
      () => send({ type: "error", id, message: "Storage unavailable" }),
    );
    return;
  }
  if (command.type === "session.source") {
    void getRunning().core.review.source(command).then(
      result => send({ type: "result", id, result }),
      () => send({ type: "error", id, message: "Could not read the file" }),
    );
    return;
  }
  if (command.type === "session.fetch") {
    void getRunning().core.review.fetch(command).then(
      result => send({ type: "result", id, result }),
      () => send({ type: "error", id, message: "Could not fetch the file" }),
    );
    return;
  }
  if (command.type === "session.part") {
    void getRunning().core.review.part(command).then(
      result => send({ type: "result", id, result }),
      () => send({ type: "error", id, message: "Could not read the file" }),
    );
    return;
  }
  if (command.type === "session.cancel-fetch") return respond(id, () => {
    getRunning().core.review.cancelFetch(command.to);
    return null;
  });
  if (simulated && (command.type === "runner.check" || command.type === "runner.setup") && simulated.id === command.id) {
    if (command.type === "runner.check") {
      const { requirements, builds } = simulated;
      const found = builds && builds.length > 1 ? builds.shift() : builds?.[0];
      return send({ type: "result", id, result: found === null ? null : { codex: false, claude: false, ...(requirements && { requirements }), ...(found && { builds: found }) } });
    }
    const steps = simulated.steps[command.agent];
    if (command.action === "close") return send({ type: "result", id, result: { state: "closed" } });
    const step = steps?.shift();
    if (command.agent === "system" && step?.result.state === "closed") delete simulated.requirements;
    if (!step || step.action !== command.action) return send({ type: "result", id, result: { state: "check-failed" } });
    setTimeout(() => send({ type: "result", id, result: step.result }), step.ms);
    return;
  }
  if (command.type === "runner.setup") {
    void runner(command.id).then(client => setup.handle(command, client))
      .then(result => send({ type: "result", id, result }), () => send({ type: "result", id, result: { state: "offline" } }));
    return;
  }
  if (command.type === "runner.check") {
    void runner(command.id).then(client => client?.checkMachine() ?? null)
      .then(result => send({ type: "result", id, result }), () => send({ type: "result", id, result: null }));
    return;
  }
  if (command.type === "runner.storage" || command.type === "runner.save-storage") {
    void runnerStorage(command).then(result => send({ type: "result", id, result }));
    return;
  }
  if (command.type === "octie.ask") {
    void getRunning().core.askOctie(command).then(
      result => send({ type: "result", id, result }),
      () => send({ type: "error", id, message: "Could not draft this template" }),
    );
    return;
  }
  if (command.type === "catalog.refresh") {
    // Answers when every agent has, so a window can say what a check found.
    void getRunning().core.refreshCatalog(command.force).then(
      result => send({ type: "result", id, result }),
      () => send({ type: "error", id, message: "The agents could not be checked" }),
    );
    return;
  }
  if (command.type === "terminal.place") {
    void getRunning().core.terminalPlace(command).then(
      result => send({ type: "result", id, result }),
      () => send({ type: "error", id, message: "The folder of the terminal could not be found" }),
    );
    return;
  }
  if (command.type === "repository.place") return respond(id, () => getRunning().core.repositoryPlace(command));
  if (!isReviewRead(command) && !isImplementationRead(command) && !isCompletionCommand(command) && !isFeatureCommand(command) && command.type !== "implementation.launch" && !isCommitsCommand(command)) return respond(id, () => getRunning().core.handle(command));
  // Asks Git, and must not hold up anything else.
  new Promise<(FromCore & { type: "result" })["result"]>((resolve) => resolve(isCommitsCommand(command) ? getRunning().core.commits.handle(command) : isCompletionCommand(command) ? getRunning().core.complete(command) : isFeatureCommand(command) ? getRunning().core.handleFeature(command) : command.type === "implementation.launch" ? getRunning().core.launch(command) : isImplementationRead(command) ? getRunning().core.readImplementation(command) : getRunning().core.review.read(command))).then(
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
