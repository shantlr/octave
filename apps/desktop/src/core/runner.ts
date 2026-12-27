import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { ScriptedAgent, scenarios, type AgentTool } from "@octave/core";
import { createDiagnostics } from "@octave/core/diagnostics";
import { createAgents } from "./agents.ts";
import { acquireLease, alive, Journal, leaseHeld } from "./journal.ts";

const [, script, role, file] = process.argv;
if (!file || !script || !existsSync(file)) process.exit(1);
const journal = new Journal(file);
const { db } = journal;
const { settings, run, approvals } = journal.job();
const owner = settings.testOwner;
const abandoned = () => !existsSync(file) || (owner && !alive(owner));
const record = createDiagnostics(settings.logPath, settings);
const ids = { discussionId: run.discussionId, agentRunId: run.runId };

/** Once dispatch has stopped, commands beyond the cursor never reached the provider. */
function returnQueued(cursor: number, sequence: number) {
  for (;;) {
    const commands = journal.read("commands", cursor);
    if (!commands.length) return sequence;
    for (const { id, body } of commands) {
      cursor = id;
      if (body.type === "steer") journal.send("output", {
        type: "message", message: { type: "steer-returned", submissionId: body.id, sequence: ++sequence },
      });
    }
  }
}

async function supervise(path: string, entry: string) {
  const lease = acquireLease(path + ".lease");
  if (!lease) return;
  db.prepare("UPDATE state SET supervisor=?").run(process.pid);
  for (;;) {
    const state = journal.state();
    if (state.done || !existsSync(path)) break;
    if (owner && !alive(owner) && !state.cancelled) {
      db.exec("UPDATE state SET cancelled=1");
      continue;
    }
    // Only a replacement supervisor gets here with a running child.
    if (leaseHeld(path + ".worker")) {
      await wait(250);
      continue;
    }
    if (state.closed || state.cancelled || state.dispatched || state.attempts >= 4) {
      // A late worker may have claimed this attempt since the read above.
      db.exec("BEGIN IMMEDIATE");
      const latest = journal.state();
      if (latest.dispatched !== state.dispatched || latest.done) {
        db.exec("ROLLBACK");
        continue;
      }
      if (!latest.closed) {
        record("runner.paused", { ...ids, reason: latest.cancelled ? "cancelled" : state.dispatched ? "delivery-unknown" : "retry-limit" });
        const last = latest.dispatched ? 0 : returnQueued(0, 0);
        const message = latest.cancelled && !latest.dispatched
          ? { type: "cancelled" as const, sequence: last + 1, isUnsent: true as const }
          : { type: "disconnected" as const };
        journal.send("output", { type: "message", message });
      }
      db.exec("UPDATE state SET done=1; COMMIT");
      break;
    }
    if (Date.now() < state.retry) {
      await wait(200);
      continue;
    }
    // Reserve the attempt before spawn. The generation fences a late child after supervisor failure.
    const attempt = state.attempts + 1;
    const retry = Date.now() + [1000, 5000, 30000, 0][attempt - 1]!;
    if (!db.prepare("UPDATE state SET attempts=?, retry=? WHERE dispatched=0 AND cancelled=0 AND closed=0").run(attempt, retry).changes) continue;
    record("runner.start", { ...ids, eventCount: attempt });
    const child = spawn(process.execPath, [entry, "execute", path, String(attempt)], { stdio: "ignore" });
    const exited = new Promise<void>(resolve => {
      child.once("error", () => resolve());
      child.once("exit", () => resolve());
    });
    db.prepare("UPDATE state SET runner=?").run(child.pid ?? 0);
    await exited;
  }
  lease.close();
}

function bind(tool: AgentTool) {
  tool.onOffered = () => { journal.send("output", { type: "offered", name: tool.name }); };
  tool.call = input => {
    const id = journal.send("output", { type: "call", name: tool.name, input });
    const result = db.prepare("SELECT result FROM output WHERE id=?");
    const buffer = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !journal.state().cancelled) {
      const answer = result.get(id)?.["result"];
      if (answer) return JSON.parse(String(answer));
      Atomics.wait(buffer, 0, 0, 25);
    }
    db.prepare("UPDATE output SET result='expired' WHERE id=? AND result IS NULL").run(id);
    return { text: "Octave is unavailable. The outcome is unknown.", isError: true };
  };
}

async function execute() {
  const sample = new ScriptedAgent({ script: scenarios[settings.scenario].script });
  const { connector, acp } = createAgents(sample, settings, record, quota => journal.send("output", { type: "quota", quota }));
  if (approvals) acp?.restoreApprovals(run.discussionId, approvals.scope, approvals.commands);
  if (run.tool) bind(run.tool);
  run.historyTools?.forEach(bind);
  // Neither provider guarantees idempotent prompt delivery. Never replay beyond this point.
  if (!db.prepare("UPDATE state SET dispatched=1, runner=? WHERE attempts=? AND dispatched=0 AND cancelled=0 AND closed=0 AND done=0").run(process.pid, Number(process.argv[4])).changes) return;
  let terminal = false;
  let sequence = 0;
  const connection = connector.connectSteerable!(run, message => {
    if ("sequence" in message) sequence = message.sequence;
    if (["completed", "failed", "cancelled", "disconnected"].includes(message.type)) {
      terminal = true;
      const saved = acp?.approvals(run.discussionId);
      if (saved) journal.send("output", { type: "approvals", approvals: saved });
    }
    journal.send("output", { type: "message", message });
    if (message.type === "steer-read" && message.startsRun) terminal = false;
  });
  let cursor = 0;
  let stopping = 0;
  let changingMode = false;
  for (;;) {
    const state = journal.state();
    if (state.closed || abandoned()) break;
    if (state.cancelled && !stopping) {
      stopping = Date.now();
      connection.cancel();
    }
    if (stopping && Date.now() - stopping > 5000) break;
    // Keep checking Stop and owner loss even if the provider never answers a mode change.
    if (!stopping && !changingMode) for (const { id, body } of journal.read("commands", cursor)) {
      cursor = id;
      if (body.type === "answer") connection.answer(body.id, body.decision);
      else if (body.type === "steer") connection.steer(body.id, body.text);
      else {
        changingMode = true;
        void Promise.resolve(connection.setAutoPermissions?.(body.auto)).catch(() => false).then(applied => {
          db.prepare("UPDATE commands SET result=? WHERE id=?").run(JSON.stringify(!!applied), id);
          changingMode = false;
        });
        break;
      }
    }
    if (terminal && !connection.pendingSteers.length) break;
    await wait(40);
  }
  connection.close();
  await connection.ended;
  db.exec("BEGIN IMMEDIATE");
  returnQueued(cursor, sequence);
  db.exec("UPDATE state SET done=1; COMMIT");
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
