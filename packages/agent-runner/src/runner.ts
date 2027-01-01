import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { offlineOctieCheck, OwnedProcesses, ScriptedAgent, scenarios, toolsOf, type AgentRun, type AgentTool, type SteerableMessage } from "@octave/core";
import { createDiagnostics } from "@octave/core/diagnostics";
import type { BackendId } from "@octave/agent-acp";
import { createAgents, reachOf, recordAccountFailure } from "./agents.ts";
import { OctieFiles } from "./octie-files.ts";
import { Decisions } from "./decisions.ts";
import { acquireLease, alive, Journal, leaseHeld, returned, type Output } from "./journal.ts";
import { JournalWatch } from "./journal-watch.ts";
import { accountPauses, accountRetries, assess, continuation, recoveredUsage, maxExits, pauseBefore, steadyTime, type Verdict } from "./recovery.ts";

const [, script, role, file] = process.argv;
if (!file || !script || !existsSync(file)) process.exit(1);
const journal = new Journal(file);
const { db } = journal;
const { settings, run, approvals } = journal.job();
const owner = settings.testOwner;
const abandoned = () => !existsSync(file) || (owner && !alive(owner));
const record = createDiagnostics(settings.logPath, settings);
const ids = { discussionId: run.discussionId, agentRunId: run.runId };

const { reach, delays } = reachOf(settings);
const isReached = () => reach(run.selection.backendId as BackendId);

/** Once dispatch has stopped, commands beyond the cursor never reached the provider. */
function returnQueued(cursor: number, sequence: number) {
  for (;;) {
    const commands = journal.read("commands", cursor);
    if (!commands.length) return sequence;
    for (const { id, body } of commands) {
      cursor = id;
      if (body.type === "steer" || body.type === "return") journal.send("output", {
        type: "message", message: { ...returned(body), sequence: ++sequence },
      });
    }
  }
}

let misses = 0;

/** Looks for as long as it takes, and starts no program meanwhile. Returns after each look, so a stop is noticed. */
async function waitForProvider() {
  const recovery = journal.recovery();
  if (!recovery) return true;
  if (await isReached()) {
    misses = 0;
    if (recovery.offline) {
      journal.setRecovery({ offline: 0 });
      journal.tell({ type: "connection", state: "connected" });
      record("runner.online", ids);
    }
    return true;
  }
  if (journal.state().cancelled) return false;
  if (!recovery.offline) {
    journal.setRecovery({ offline: 1 });
    journal.tell({ type: "connection", state: recovery.round === 0 ? "unsent" : "lost" });
    record("runner.offline", ids);
  }
  // The clock and not the timer decides, because a computer that slept has waited long enough.
  const next = Date.now() + delays[Math.min(misses++, delays.length - 1)]!;
  while (Date.now() < next) {
    const { cancelled, closed, done } = journal.state();
    if (cancelled || closed || done || abandoned()) break;
    await wait(200);
  }
  return false;
}

/** Whether nothing of the last agent runs any more. */
async function hasStopped(provider: number, owned: OwnedProcesses | undefined) {
  owned?.stopLooking();
  if (owned && (await owned.settle(3000)) > 0) {
    await owned.end();
    if ((await owned.settle(1000)) > 0) return false;
  }
  // The agent leads a process group. Its adapter ends it when the worker is gone.
  for (const end = Date.now() + 10_000; provider && Date.now() < end; await wait(100)) {
    try {
      process.kill(-provider, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
    }
  }
  return !provider;
}

/** The worker is gone, and its prompt was sent. Goes on with the work only when that is safe. */
async function recover(owned: OwnedProcesses | undefined) {
  const recovery = journal.recovery()!;
  const isStopped = await hasStopped(recovery.provider, owned);
  const outputs = journal.outputs(recovery.mark);
  const lost = outputs.findLast((output) => output.type === "lost");
  // Has its own limit and pauses, so it does not count with the others.
  const slowAt = lost?.how === "account" ? lost.at : undefined;
  const isOutage = slowAt === undefined && (lost?.how === "ended" || !(await isReached()));
  let verdict: Verdict = isStopped ? assess({ outputs, all: journal.outputs(), session: run.session.providerSessionId }) : { type: "pause", reason: "not-stopped", actions: [] };
  const goesOn = verdict.type === "continue" || verdict.type === "resend";
  const exits = recovery.exits + (isOutage || slowAt !== undefined ? 0 : 1);
  if (goesOn && exits > maxExits) verdict = { type: "pause", reason: "restart-limit", actions: [] };

  db.exec("BEGIN IMMEDIATE");
  const { cancelled, closed, done, attempts } = journal.state();
  // The loop ends it in these cases.
  if (done || closed) return void db.exec("ROLLBACK");
  // A worker that was killed could not say these itself.
  journal.expireRequests();
  journal.settleSteers(recovery.taken, true);
  // Its agent is gone, so nobody waits for these. The next one asks for itself.
  db.exec("UPDATE output SET result='expired' WHERE result IS NULL AND json_extract(body, '$.type')='call'");
  const messages = journal.outputs().flatMap((output) => (output.type === "message" ? [output.message] : []));
  if (cancelled) {
    db.exec("COMMIT");
    db.exec("BEGIN IMMEDIATE");
    returnQueued(recovery.taken, journal.sequence());
    if (verdict.type !== "finished") journal.tell({ type: "cancelled", ...(verdict.type === "resend" && recovery.round === 0 && { isUnsent: true as const }) });
    db.exec("UPDATE state SET done=1; COMMIT");
    return;
  }
  if (verdict.type === "finished" || verdict.type === "pause") {
    returnQueued(recovery.taken, journal.sequence());
    if (verdict.type === "pause") journal.tell({ type: "paused", pause: { reason: verdict.reason, actions: verdict.actions } });
    else if (!messages.some(({ type }) => ["completed", "failed", "cancelled", "disconnected"].includes(type))) journal.tell({ type: "completed" });
    db.exec("UPDATE state SET done=1; COMMIT");
    record("runner.paused", { ...ids, reason: verdict.type === "pause" ? verdict.reason : "already-finished" });
    return;
  }
  const brief = Date.now() - recovery.started < steadyTime ? recovery.brief : 0;
  if (verdict.type === "continue") journal.send("output", { type: "continues", session: verdict.session, done: verdict.done, cutOff: verdict.cutOff });
  journal.setRecovery({ round: recovery.round + (verdict.type === "continue" ? 1 : 0), exits, brief: slowAt === undefined ? brief + 1 : brief, base: attempts, mark: journal.lastOutput() });
  db.prepare("UPDATE state SET dispatched=0, retry=?").run(slowAt === undefined ? Date.now() + pauseBefore(brief) : slowAt + accountPauses[accountRetries(journal.outputs()) - 1]!);
  db.exec("COMMIT");
  record("runner.continued", { ...ids, reason: slowAt !== undefined ? "account" : isOutage ? "outage" : "exited", eventCount: recovery.round + 1 });
}

/** A command that starts and loses its agent between two looks is not noticed. */
const lookEvery = 1000;

async function supervise(path: string, entry: string) {
  const lease = acquireLease(path + ".lease");
  if (!lease) return;
  db.prepare("UPDATE state SET supervisor=?").run(process.pid);
  /** What the last agent started. Its commands can outlive it. */
  let owned: OwnedProcesses | undefined;
  for (;;) {
    const state = journal.state();
    const recovery = journal.recovery();
    if (state.done || !existsSync(path)) break;
    if (owner && !alive(owner) && !state.cancelled) {
      db.exec("UPDATE state SET cancelled=1");
      continue;
    }
    // Only a replacement supervisor gets here with a running child.
    if (leaseHeld(path + ".worker")) {
      owned ??= state.runner ? new OwnedProcesses(state.runner, lookEvery) : undefined;
      await wait(250);
      continue;
    }
    if (recovery && state.dispatched && !state.closed && !state.cancelled) {
      await recover(owned);
      owned = undefined;
      continue;
    }
    const round = recovery?.round ?? 0;
    const attempts = state.attempts - (recovery?.base ?? 0);
    if (state.closed || state.cancelled || state.dispatched || attempts >= 4) {
      // A late worker may have claimed this attempt since the read above.
      db.exec("BEGIN IMMEDIATE");
      const latest = journal.state();
      if (latest.dispatched !== state.dispatched || latest.done) {
        db.exec("ROLLBACK");
        continue;
      }
      if (!latest.closed) {
        record("runner.paused", { ...ids, reason: latest.cancelled ? "cancelled" : state.dispatched ? "delivery-unknown" : "retry-limit" });
        if (!latest.dispatched) returnQueued(recovery?.taken ?? 0, journal.sequence());
        if (latest.cancelled && !latest.dispatched) journal.tell({ type: "cancelled", ...(round === 0 && { isUnsent: true as const }) });
        // The person stopped it while nobody worked on it.
        else if (latest.cancelled && recovery) journal.tell({ type: "cancelled" });
        else if (round > 0) journal.tell({ type: "paused", pause: { reason: "restart-limit", actions: [] } });
        else journal.send("output", { type: "message", message: { type: "disconnected" } });
      }
      db.exec("UPDATE state SET done=1; COMMIT");
      break;
    }
    if (Date.now() < state.retry) {
      await wait(200);
      continue;
    }
    if (!(await waitForProvider())) continue;
    // Reserve the attempt before spawn. The generation fences a late child after supervisor failure.
    const attempt = state.attempts + 1;
    const retry = Date.now() + [1000, 5000, 30000, 0][attempts]!;
    if (!db.prepare("UPDATE state SET attempts=?, retry=? WHERE dispatched=0 AND cancelled=0 AND closed=0").run(attempt, retry).changes) continue;
    record("runner.start", { ...ids, eventCount: attempt, ...(round > 0 && { sequence: round }) });
    const child = spawn(process.execPath, [entry, "execute", path, String(attempt)], { stdio: "ignore" });
    const exited = new Promise<void>(resolve => {
      child.once("error", () => resolve());
      child.once("exit", () => resolve());
    });
    db.prepare("UPDATE state SET runner=?").run(child.pid ?? 0);
    owned?.stopLooking();
    owned = child.pid ? new OwnedProcesses(child.pid, lookEvery) : undefined;
    await exited;
  }
  owned?.stopLooking();
  lease.close();
}

/** On This Mac, a missing answer means that Octave was closed. On a runner that is normal, and the agent waits. */
const answerWithin = settings.runner || run.octie ? Number.POSITIVE_INFINITY : 30_000;

function bind(tool: AgentTool) {
  tool.onOffered = () => { journal.send("output", { type: "offered", name: tool.name }); };
  const call = async (input: unknown) => {
    const budget = tool.name === "octie_allow_request";
    const local = budget && run.octie && !settings.runner && existsSync(settings.databasePath);
    const check = () => {
      const last = journal.outputs().findLast(o=>o.type==="message" && o.message.type==="usage");
      const usage = last?.type==="message" && last.message.type==="usage" ? last.message.usage : undefined;
      return offlineOctieCheck(settings.databasePath,run,usage);
    };
    const id = journal.send("output", { type: "call", name: tool.name, input });
    const result = db.prepare("SELECT result FROM output WHERE id=?");
    const started = Date.now();
    const watch = settings.runner && new JournalWatch(file!);
    try {
      const timeout = budget ? 15000 : answerWithin;
      let retry = started + 300;
      while (Date.now() - started < timeout && !journal.state().cancelled) {
        const answer = result.get(id)?.["result"];
        if (answer) {
          const reply = JSON.parse(String(answer)) as ReturnType<AgentTool["call"]>;
          if (reply.image) db.prepare("UPDATE output SET result=? WHERE id=?").run(JSON.stringify({ text: reply.text, isError: reply.isError }), id);
          return reply;
        }
        if (local && Date.now() >= retry) {
          const allowed = check();
          retry = Date.now()+1000;
          if (allowed !== undefined && db.prepare("UPDATE output SET result='expired' WHERE id=? AND result IS NULL").run(id).changes) {
            return {text:allowed?"allow":"stop",isError:!allowed};
          }
        }
        await (watch && timeout === Infinity ? watch.changed() : wait(25));
      }
    } finally {
      watch?.close();
    }
    db.prepare("UPDATE output SET result='expired' WHERE id=? AND result IS NULL").run(id);
    return { text: "Tool call timed out or was cancelled. The outcome is unknown.", isError: true };
  };
  // In the core a tool answers at once. Here the answer comes from there, and only the server of the tools waits for it.
  Object.assign(tool, { call });
}

async function execute() {
  const attempt = Number(process.argv[4]);
  /** After a failed account check: whether the provider could be reached at that moment. */
  let look: Promise<boolean> | undefined;
  /** Only on a runner. macOS says nothing about a change in a file that stays open. */
  const watch = settings.runner && new JournalWatch(file!);
  let isConfirmed = false;
  /** What the person wrote before the agent confirmed its account, with its number in the journal. Another agent can still get it. */
  let held: { id: number; submissionId: string; text: string }[] = [];
  const sample = new ScriptedAgent({ script: scenarios[settings.scenario].script });
  const { connector, acp } = createAgents(sample, settings, record, {
    onQuota: quota => journal.send("output", { type: "quota", quota }),
    onSent: () => journal.send("output", { type: "sent" }),
    onAccount: report => {
      if (report.problem) look = recordAccountFailure(record, reach, report, attempt);
      else confirmed();
    },
  });
  if (!run.octie && approvals) acp?.restoreApprovals(run.discussionId, approvals.scope, approvals.commands);
  toolsOf(run).forEach(bind);
  const decisions = run.octie ? new OctieFiles(settings.runner ? run.octieRemoteRoots ?? [settings.runner.project] : run.researchRoots ?? [],message=>forward(message)) : settings.runner && new Decisions(run.runId, (message) => forward(message));
  if (decisions) run.historyTools = [...run.historyTools ?? [], decisions.tool];
  // Neither provider guarantees idempotent prompt delivery. Never replay beyond this point.
  if (!db.prepare("UPDATE state SET dispatched=1, runner=? WHERE attempts=? AND dispatched=0 AND cancelled=0 AND closed=0 AND done=0").run(process.pid, attempt).changes) return;
  const recovery = journal.recovery();
  const round = recovery?.round ?? 0;
  const addPrior = run.octie && round ? recoveredUsage(journal.outputs()) : undefined;
  let work: AgentRun = run;
  if (round > 0) {
    const plan = journal.outputs().findLast(output => output.type === "continues") as Extract<Output, { type: "continues" }>;
    const auto = journal.latestMode();
    if (auto !== undefined && run.workspace) run.workspace.autoPermissions = auto;
    work = continuation(run, { ...plan, type: "continue" }, round);
    journal.tell({ type: "connection", state: "connected", continues: true });
    record("runner.start", { ...ids, sequence: round, reason: "continued" });
  }
  if (recovery) journal.setRecovery({ started: Date.now(), offline: 0, provider: 0 });
  // An answer to a request of an earlier worker may never reach one of this.
  const suffix = round > 0 ? `-r${round}` : "";
  let terminal = false;
  let isLost = false;
  let sequence = journal.sequence();
  /** Messages that wait until it is clear whether the end before them came from a lost connection. */
  let waiting: SteerableMessage[] | undefined;
  const confirmed = () => {
    isConfirmed = true;
    watch?.wake();
    const connected = journal.outputs().findLast(output => output.type === "message" && output.message.type === "connection");
    if (connected?.type === "message" && connected.message.type === "connection" && connected.message.state === "slow") forward({ type: "connection", sequence: 0, state: "connected" });
  };
  const lose = (message: SteerableMessage, isSlow = false) => {
    if (isSlow) forward({ type: "connection", sequence: 0, state: "slow" });
    isLost = true;
    journal.send("output", { type: "lost", at: Date.now(), how: isSlow ? "account" : message.type === "failed" && message.code === "connection-lost" ? "ended" : "exited", ...("isUnsent" in message && message.isUnsent && { isUnsent: true }) });
    record("runner.lost", { ...ids, reason: message.type === "failed" ? message.code : message.type });
  };
  const flush = () => {
    const messages = waiting ?? [];
    waiting = undefined;
    messages.forEach(forward);
  };
  const receive = (message: SteerableMessage) => {
    if (waiting) {
      waiting.push(message);
      // The agent goes on by itself, so it has its connection.
      if (message.type === "steer-read" && message.startsRun) flush();
      return;
    }
    if (recovery && !stopping && !journal.state().cancelled && !isLost) {
      if (message.type === "disconnected" || (message.type === "failed" && message.code === "connection-lost")) return lose(message);
      // Without a connection, an agent can also fail to start or to show who is signed in.
      if (message.type === "failed" && ["backend-error", "signed-out", "billing-unclear", "start-failed", "start-timeout", "no-progress"].includes(message.code)) {
        waiting = [message];
        // The only refusal that can pass by itself, and only a prompt that never left may go out again.
        const isSlow = message.accountProblem === "account-no-status" && message.isUnsent === true;
        void (look ?? isReached()).then(reached => {
          if (!waiting) return;
          if (isSlow && journal.state().cancelled) {
            waiting[0] = { type: "cancelled", sequence: 0, ...(round === 0 && { isUnsent: true as const }) };
            return flush();
          }
          if (reached && !(isSlow && accountRetries(journal.outputs()) < accountPauses.length)) return flush();
          const [end, ...rest] = waiting;
          waiting = undefined;
          lose(end!, reached);
          rest.forEach(forward);
        });
        return;
      }
    }
    forward(message);
  };
  const forward = (original: SteerableMessage) => {
    // It ends with the lost connection. Whatever it said after that about itself is no end of the run.
    if (isLost && !original.type.startsWith("steer-") && original.type !== "request-expired") return;
    const message = ("sequence" in original ? { ...original, sequence: ++sequence } : original) as SteerableMessage;
    if (message.type === "permission" || message.type === "request-expired" || message.type === "blocked") message.requestId += suffix;
    if (message.type === "usage" && round > 0) {
      message.usage = { ...message.usage, leftOut: "earlier-answers" };
      if (addPrior) message.usage = addPrior(message.usage);
    }
    if (message.type === "connection" && recovery) journal.setRecovery({ offline: message.state === "lost" ? 1 : 0 });
    if (["completed", "failed", "cancelled", "disconnected"].includes(message.type)) {
      terminal = true;
      const saved = !run.octie && acp?.approvals(run.discussionId);
      if (saved) journal.send("output", { type: "approvals", approvals: saved });
    }
    journal.send("output", { type: "message", message });
    if (run.octie && !settings.runner && message.type==="usage" && existsSync(settings.databasePath)) {
      offlineOctieCheck(settings.databasePath,run,message.usage);
    }
    if (message.type === "steer-read" && message.startsRun) terminal = false;
  };
  let cursor = recovery?.taken ?? 0;
  let stopping = 0;
  const connection = connector.connectSteerable!(work, receive);
  let provider = 0;
  /** Codex starts only after its settings are ready, but always long before it could get the message. */
  const noteProvider = () => {
    if (provider || !connection.processId) return;
    provider = connection.processId;
    if (recovery) journal.setRecovery({ provider });
  };
  noteProvider();
  /** Up to where another worker need not read again. */
  const taken = () => held[0] ? held[0].id - 1 : cursor;
  let changingMode = false;
  for (;;) {
    noteProvider();
    // Read before the state. Whatever follows a stop then never reaches the agent.
    const commands = changingMode ? [] : journal.read("commands", cursor);
    const state = journal.state();
    if (state.closed || abandoned()) break;
    if (state.cancelled && !stopping) {
      stopping = Date.now();
      decisions?.expireAll();
      connection.cancel();
    }
    if (stopping && Date.now() - stopping > 5000) break;
    if (isConfirmed && held.length && !stopping) {
      const messages = held;
      held = [];
      // Noted first, as below.
      if (recovery) journal.setRecovery({ taken: cursor });
      for (const { submissionId, text } of messages) connection.steer(submissionId, text);
    }
    // Keep checking Stop and owner loss even if the provider never answers a mode change.
    if (!stopping) for (const { id, body } of commands) {
      cursor = id;
      if (body.type === "steer" && !isConfirmed) held.push({ id, submissionId: body.id, text: body.text });
      // Noted first. A command that may have reached the agent never goes to another one.
      if (recovery) journal.setRecovery({ taken: taken() });
      if (body.type === "answer") {
        if (!body.id.endsWith(suffix)) continue;
        if (recovery && body.decision !== "deny") journal.send("output", { type: "answered", requestId: body.id });
        const requestId = body.id.slice(0, body.id.length - suffix.length);
        if (!decisions?.answer(requestId, body.decision)) connection.answer(requestId, body.decision);
      }
      else if (body.type === "return") forward({ ...returned(body), sequence: 0 });
      else if (body.type === "steer") {
        if (isConfirmed) connection.steer(body.id, body.text);
      }
      else {
        changingMode = true;
        void Promise.resolve(connection.setAutoPermissions?.(body.auto)).catch(() => false).then(applied => {
          db.prepare("UPDATE commands SET result=? WHERE id=?").run(JSON.stringify(!!applied), id);
          changingMode = false;
        });
        break;
      }
    }
    if (isLost || (terminal && !connection.pendingSteers.length)) break;
    // The number of the agent's process is not in the journal before this loop writes it there.
    await (watch ? watch.changed(provider ? undefined : 40) : wait(40));
  }
  watch?.close();
  if (run.octie) decisions?.expireAll();
  connection.close();
  await connection.ended;
  if (waiting) flush();
  // The supervisor decides how it goes on.
  if (isLost) return;
  db.exec("BEGIN IMMEDIATE");
  returnQueued(taken(), sequence);
  db.exec("UPDATE state SET done=1; COMMIT");
  // Nobody waits for it any more, but the log should have it.
  await look;
}

if (role === "supervise") await supervise(file, script);
else if (role === "execute" && !abandoned()) {
  const worker = acquireLease(file + ".worker");
  if (worker) {
    await execute();
    worker.close();
  }
}
db.close();
process.exit(0);
