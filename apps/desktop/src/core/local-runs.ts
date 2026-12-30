import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { StartupError, isSteerMessage, type AgentConnector, type AgentRun, type SteerableConnection, type SteerableMessage, type Survivor } from "@octave/core";
import { Journal, leaseHeld, removeJournal, type Approvals, type State } from "./journal.ts";
import type { MessageWatch } from "./agents.ts";
import type { CoreSettings } from "./protocol.ts";

const isId = (id: string) => /^[a-f0-9-]{36}$/.test(id);

/** Longer than a replacement needs to take over from a supervisor that has just ended. */
const goneAfter = 3000;
const lookEvery = 500;
/** How long the journal of a connected run may fail before the run counts as lost. */
const unreadableAfter = 3000;

/** Reads only the locks and one flag, so it is safe for a runner of any version. */
function watchSurvivor(file: string, isOwn: (journal: Journal) => boolean): Survivor {
  const { promise: ended, resolve } = Promise.withResolvers<"finished" | "gone">();
  /** Undefined when the journal is of another version, or not ours to use. */
  const withOwn = <Result>(use: (journal: Journal) => Result): Result | undefined => {
    let journal: Journal | undefined;
    try {
      journal = new Journal(file);
      return isOwn(journal) ? use(journal) : undefined;
    } catch {
      return undefined;
    } finally {
      if (journal?.db.isOpen) journal.db.close();
    }
  };
  let freeSince: number | undefined;
  const timer = setInterval(() => {
    try {
      if (existsSync(file) && (leaseHeld(file + ".lease") || leaseHeld(file + ".worker"))) {
        freeSince = undefined;
        return;
      }
    } catch {
      // Not knowing is no reason to let somebody else in.
      freeSince = undefined;
      return;
    }
    const isDone = withOwn(journal => journal.state().done) === 1;
    freeSince ??= Date.now();
    if (!isDone && Date.now() - freeSince < goneAfter) return;
    // Whoever still comes late finds that there is nothing left to do.
    if (!isDone) withOwn(journal => journal.db.exec("UPDATE state SET cancelled=1, closed=1, done=1"));
    clearInterval(timer);
    resolve(isDone ? "finished" : "gone");
  }, lookEvery);
  return {
    ended,
    cancel: () => withOwn(journal => (journal.db.exec("UPDATE state SET cancelled=1"), true)) ?? false,
    close: () => clearInterval(timer),
  };
}

/** Quit can land after the final workspace commit but before the last cleanup poll. Removes only what is over and was read to the end. */
export function sweepJournals(databasePath: string) {
  const folder = join(dirname(databasePath), "runners");
  if (!existsSync(folder) || realpathSync(folder) !== folder) return;
  for (const name of readdirSync(folder)) {
    if (!/^[a-f0-9-]{36}\.db$/.test(name)) continue;
    const file = join(folder, name);
    try {
      if (realpathSync(file) !== file || leaseHeld(file + ".lease") || leaseHeld(file + ".worker")) continue;
      const journal = new Journal(file);
      let state: State;
      try {
        state = journal.state();
      } finally {
        journal.db.close();
      }
      if (state.closed && state.done) removeJournal(file);
    } catch {
      // Leave unknown versions alone. A live connection checks compatibility by itself.
    }
  }
}

export function supervise(connector: AgentConnector, settings: CoreSettings, watch: MessageWatch, entry: string) {
  const folder = join(dirname(settings.databasePath), "runners");
  const direct = connector.connectSteerable?.bind(connector);
  const approvals = new Map<string, Approvals>();
  let prompts = 0;
  function path(id: string) {
    if (!isId(id)) throw Error("Invalid connection");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, id + ".db");
    if (realpathSync(folder) !== folder || (existsSync(file) && realpathSync(file) !== file)) throw Error("Invalid runner folder");
    return file;
  }
  /** Whether this Octave wrote it, for this profile and in this way of running agents. */
  const isOwn = (journal: Journal, id: string) => {
    const { settings: job, run } = journal.job();
    return job.databasePath === settings.databasePath && job.profileId === settings.profileId && job.agents?.mode === settings.agents?.mode && run.connectionId === id;
  };
  connector.survivor = id => {
    if (!isId(id)) return undefined;
    const file = path(id);
    return existsSync(file) ? watchSurvivor(file, journal => isOwn(journal, id)) : undefined;
  };
  connector.resume = id => {
    // Older stores also have connection IDs that predate supervised runs.
    if (!isId(id)) return;
    const file = path(id);
    if (!existsSync(file)) return;
    if (!settings.agents || settings.agents.mode === "replay") throw new StartupError("runner-incompatible");
    const journal = new Journal(file);
    try {
      if (!isOwn(journal, id)) throw new StartupError("runner-incompatible");
      const job = journal.job();
      const { tool: _tool, coordinationTool: _coordination, historyTools: _history, studioTool: _studio, ...run } = job.run;
      if (run.workspace) {
        const mode = journal.db.prepare("SELECT body FROM commands WHERE result='true' ORDER BY id DESC LIMIT 1").get();
        if (mode) run.workspace.autoPermissions = JSON.parse(String(mode["body"])).auto;
      }
      return run;
    } finally {
      journal.db.close();
    }
  };
  if (!direct || !settings.agents || settings.agents.mode === "replay") return () => 0;
  connector.connectSteerable = (run, receive) => {
    if (!run.connectionId || run.origin !== "user" || !["codex", "claude-code"].includes(run.selection.backendId)) return direct(run, receive);
    const file = path(run.connectionId);
    const resume = run.resume;
    if (!resume) prompts++;
    const journal = new Journal(file, resume ? undefined : { run, settings, approvals: approvals.get(run.discussionId) });
    approvals.delete(run.discussionId);
    try {
      return attach(journal, file, run, receive);
    } catch (error) {
      journal.db.close();
      throw error;
    }
  };
  return () => prompts;

  function attach(journal: Journal, file: string, run: AgentRun, receive: (message: SteerableMessage) => void): SteerableConnection {
    const { db } = journal;
    const pending = new Set(run.resume?.pending);
    const tools = [run.tool, run.coordinationTool, ...run.historyTools ?? [], run.studioTool];
    const modes = new Map<number, (ok: boolean) => void>();
    let cursor = 0;
    let closed = false;
    let detached = false;
    let launches = 0;
    let lastLaunch = 0;
    const { promise: ended, resolve } = Promise.withResolvers<void>();
    function launch() {
      launches++;
      lastLaunch = Date.now();
      const child = spawn(process.execPath, [entry, "supervise", file], {
        detached: true, stdio: "ignore", cwd: folder, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      });
      child.on("error", () => {});
      child.unref();
      return child.pid;
    }
    const initial = journal.state();
    const processId = initial.done || leaseHeld(file + ".lease") ? initial.supervisor : launch();
    /** Until the first message is sent, also while its agent waits for a connection or is tried again. */
    const settleStart = watch.messageStarts(run.selection.backendId);
    let lastCheck = Date.now();
    function finish() {
      clearInterval(timer);
      settleStart("failed");
      for (const settle of modes.values()) settle(false);
      db.close();
      resolve();
    }
    function poll() {
      const state = journal.state();
      if (!state.done && Date.now() - lastCheck > 1000 && Date.now() - lastLaunch > 3000) {
        lastCheck = Date.now();
        if (!leaseHeld(file + ".lease")) {
          if (launches < 3) launch();
          else if (!leaseHeld(file + ".worker")) {
            db.exec("UPDATE state SET done=1, closed=1");
            if (!closed) receive({ type: "disconnected" });
          }
        }
      }
      if (closed) {
        if (state.done && !leaseHeld(file + ".lease") && !leaseHeld(file + ".worker")) {
          finish();
          removeJournal(file);
        }
        return;
      }
      for (const [id, settle] of modes) {
        const result = db.prepare("SELECT result FROM commands WHERE id=?").get(id)?.["result"];
        if (result) {
          settle(result === "true");
          modes.delete(id);
        }
      }
      const rows = journal.read("output", cursor);
      for (const { id, body, result } of rows) {
        cursor = id;
        if (body.type === "sent") settleStart("sent");
        else if (body.type === "message") {
          const message = body.message;
          if (message.type === "failed" || message.type === "disconnected") settleStart("failed");
          // The journal of an older version does not say when the message was sent.
          else if (message.type !== "session" && message.type !== "inventory" && message.type !== "connection" && !isSteerMessage(message)) settleStart("sent");
          const unsettled = isSteerMessage(message) && pending.has(message.submissionId);
          if (!unsettled && "sequence" in message && message.sequence <= (run.resume?.sequence ?? 0)) {
            run.resume?.restore(message);
            continue;
          }
          if (isSteerMessage(message)) pending.delete(message.submissionId);
          receive(message);
          if (closed || detached) return;
        } else if (body.type === "approvals") {
          if (!run.resume) approvals.set(run.discussionId, body.approvals);
        } else if (body.type === "quota") watch.observeQuota(body.quota);
        else if (!result && (body.type === "call" || body.type === "offered")) {
          const tool = tools.find(t => t?.name === body.name);
          const answer = body.type === "call" ? tool?.call(body.input) : tool?.onOffered();
          db.prepare("UPDATE output SET result=? WHERE id=?").run(JSON.stringify(answer ?? { text: "Unavailable", isError: true }), id);
        }
      }
      if (state.done && !rows.length) receive({ type: "disconnected" });
    }
    let failingSince: number | undefined;
    const timer = setInterval(() => {
      try {
        poll();
        failingSince = undefined;
      } catch {
        // One run that cannot be read must not end the whole core. A lock passes by itself.
        failingSince ??= Date.now();
        if (closed || detached || Date.now() - failingSince < unreadableAfter) return;
        try {
          receive({ type: "disconnected" });
        } catch {
          // Its record cannot be written either. The next start settles it.
          if (!detached && db.isOpen) connection.detach();
        }
      }
    }, 40);
    const connection = {
      source: settings.agents?.mode === "live" ? "live" : "replay",
      processId, ended,
      get pendingSteers() { return [...pending]; },
      steer(id, text) {
        journal.send("commands", { type: "steer", id, text });
        pending.add(id);
      },
      setAutoPermissions: auto => new Promise(resolve => modes.set(journal.send("commands", { type: "auto", auto }), resolve)),
      answer(id, decision) {
        const sent = db.prepare("SELECT 1 FROM commands WHERE json_extract(body, '$.type')='answer' AND json_extract(body, '$.id')=?").get(id);
        if (!sent) journal.send("commands", { type: "answer", id, decision });
      },
      cancel() { db.exec("UPDATE state SET cancelled=1"); },
      close() {
        db.exec("UPDATE state SET closed=1");
        closed = true;
        settleStart("failed");
      },
      detach() {
        detached = true;
        finish();
      },
    } satisfies SteerableConnection;
    return connection;
  }
}
