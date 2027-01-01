import type { DatabaseSync } from "node:sqlite";
import type { AgentConnection, AgentMessage, AgentRun } from "../agent.ts";
import { toolsOf } from "../run-output.ts";
import { syncBrainstorm } from "./brainstorm.ts";
import type { RunnerPlace, Status } from "./command.ts";
import type { DiscussionRunners } from "./discussions.ts";

interface OldRunOptions {
  db: DatabaseSync;
  run: AgentRun;
  id: string;
  place: RunnerPlace;
  isConfirmed: boolean;
  isImplementation: boolean;
  confirm: () => void;
  runners: DiscussionRunners | undefined;
  receive: (message: AgentMessage) => void;
  contact: (isConnected: boolean) => void;
}

/**
 * Follows a run that began before agents on a runner had the same program as on this Mac. Its worker takes no messages, so they wait
 * in the queue. Nothing starts here any more.
 */
export function followOldRun({ db, run: request, id, place, isConfirmed, isImplementation, confirm, runners, receive, contact: report }: OldRunOptions): AgentConnection {
  const { session } = place;
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='runs'").get()) {
    db.prepare("UPDATE runs SET legacy_runner=1 WHERE id=?").run(request.runId);
  }
  const workspace = !isImplementation && request.brainstormFolder;
  const tools = toolsOf(request);
  const answers = new Map<string, boolean>();
  let conflicts: string[] = [];
  let known = isConfirmed;
  let stopped = false;
  let closed = false;
  let cursor = 0;
  let timer: NodeJS.Timeout | undefined;
  let online: boolean | undefined;
  const detach = () => {
    closed = true;
    clearTimeout(timer);
  };
  const contact = (connected: boolean) => {
    if (online !== connected) {
      runners?.contact?.(request.discussionId, connected);
      report(connected);
    }
    online = connected;
  };

  const sync = async () => {
    if (!runners) throw Error("Runner unavailable");
    const host = await runners.resolve(place);
    if (closed) return;
    let result = await host.status(id, cursor);
    if (closed) return;
    if (stopped || (!result && !known)) {
      // One that did not begin until now never does.
      await host.cancel(id);
      result = await host.status(id, cursor);
    } else if (result?.state === "running" && host.reply) {
      for (const [call, allow] of answers) {
        if (closed || stopped) return;
        if (await host.reply(id, call, { text: allow ? "Approved" : "Denied", isError: !allow })) answers.delete(call);
      }
      for (const call of result.calls ?? []) {
        if (closed || stopped) return;
        // Claim before invoking. A crash mid-call must never replay a write.
        const claimed = db.prepare("INSERT OR IGNORE INTO remote_tool_results VALUES(?,?,NULL)").run(id, call.id);
        if (claimed.changes) {
          const tool = tools.find(t => t.name === call.name);
          const response = tool?.call(call.input) ?? { text: "Tool unavailable in this run", isError: true };
          db.prepare("UPDATE remote_tool_results SET response=? WHERE connection=? AND call_id=?")
            .run(JSON.stringify(response), id, call.id);
        }
        const saved = db.prepare("SELECT response FROM remote_tool_results WHERE connection=? AND call_id=?").get(id, call.id);
        await host.reply(id, call.id, saved?.["response"] ? JSON.parse(String(saved["response"])) :
          { text: "Interrupted tool call. Check its result before retrying.", isError: true });
      }
    }
    if (!result) throw Error("Previously confirmed launch missing");
    if (!closed && workspace && host.brainstorm && !result.neverStarted &&
        ["completed", "failed", "cancelled"].includes(result.state)) {
      conflicts = (await syncBrainstorm(db, host, session, workspace, () => !closed))?.conflicts ?? [];
    }
    return result;
  };

  const poll = async () => {
    if (closed) return;
    let status: Status | undefined;
    try {
      status = await sync();
    } catch {
      if (!closed) contact(false);
    }
    if (closed) return;
    if (status) {
      contact(true);
      if (!known && !status.neverStarted) confirm();
      known = true;
      for (const { sequence, text, decision } of status.events) {
        if (sequence !== cursor + 1) {
          contact(false);
          timer = setTimeout(poll, 1000);
          return;
        }
        const message = decision ?
          { type: "permission" as const, sequence, requestId: id + ":" + decision, title: "Remote agent requests approval", detail: text } :
          { type: "text" as const, sequence, text };
        if (request.resume && sequence <= request.resume.sequence) request.resume.restore(message);
        else receive(message);
        cursor = sequence;
        if (closed) return;
      }
      if (conflicts.length && workspace) {
        const message = { type: "text" as const, sequence: ++cursor,
          text: "\n\nOctave found conflicting edits in " + conflicts.join(", ") + ". Both versions and deletion decisions are saved in " + workspace + "/sync-conflicts." };
        if (request.resume && cursor <= request.resume.sequence) request.resume.restore(message);
        else receive(message);
      }
      const sequence = cursor + 1;
      if (status.neverStarted) return receive(stopped ? { type: "cancelled", isUnsent: true, sequence } : { type: "failed", code: "start-failed", isUnsent: true, sequence });
      switch (status.state) {
        case "completed":
        case "cancelled":
          return receive({ type: status.state, sequence });
        case "failed":
          return receive({ type: "failed", code: "start-failed", sequence });
        case "interrupted":
          return receive({ type: "disconnected" });
      }
    }
    timer = setTimeout(poll, runners?.pollMs ?? (online ? 1000 : 5000));
  };

  queueMicrotask(() => void poll());
  return {
    source: "live",
    waitsForRemoteStop: true,
    queuesMessages: true,
    detach, close: detach,
    cancel() { stopped = true; },
    answer(requestId, decision) {
      if (requestId.startsWith(id + ":")) answers.set(requestId.slice(id.length + 1), decision !== "deny");
    },
  };
}
