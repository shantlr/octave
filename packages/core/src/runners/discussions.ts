import type { Attachment, RunnerAgent, RunnerPreference } from "@octave/contracts";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { deliverAttachments, undeliveredBy } from "./attachments.ts";
import { syncBrainstorm } from "./brainstorm.ts";
import type { SharedFiles } from "./command.ts";
import type { AgentConnection, AgentMessage, AgentRun } from "../agent.ts";
import { RunnerAccountError, RunnerSetupError, type CommandRunner, type RunnerPlace, type Status } from "./command.ts";

export interface DiscussionSource { path: string; revision: string; implementation?: boolean }
export class MissingSource extends Error {}

export interface DiscussionRunners {
  resolve(place: RunnerPlace): CommandRunner | Promise<CommandRunner>;
  pin?(paths: string[]): DiscussionSource | undefined;
  /** Prepare the pinned checkout only after confirming the launch is missing. */
  prepare(place: RunnerPlace, selection: AgentRun["selection"], prompt: string, source?: DiscussionSource): Promise<string | { agent: RunnerAgent }>;
  /** Fails when the file is gone. */
  readAttachment?(file: Attachment): Promise<Buffer>;
  contact?(discussionId: string, connected: boolean): void;
  pollMs?: number;
  /** How long a cleanup waits for a runner that it could not reach. */
  retryMs?: number;
}

/**
 * What the Mac knows about the checkout of a session. `unsure`: a removal was sent, and may have happened. Until the next run has
 * started, an empty workspace on the runner then means a new checkout, and never that somebody deleted the files.
 */
type CheckoutState = "unsure" | "removed" | null;

export interface RemoteCheckout extends RunnerPlace {
  discussionId: string;
  isImplementation: boolean;
}

export const runnerStorageMigration = `
  ALTER TABLE runner_machines ADD COLUMN storage TEXT;
  ALTER TABLE discussion_runners ADD COLUMN storage TEXT;
  ALTER TABLE discussion_runners ADD COLUMN checkout TEXT CHECK (checkout IN ('unsure', 'removed'));
`;

export const discussionRunnerMigration = `
  CREATE TABLE runner_preferences(
    project TEXT NOT NULL, mode TEXT NOT NULL, runner TEXT NOT NULL, PRIMARY KEY(project, mode)
  );
  CREATE TABLE runner_machines(
    id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE NOT NULL,
    host TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE discussion_runners(
    discussion TEXT PRIMARY KEY REFERENCES discussions(id) ON DELETE CASCADE,
    runner TEXT NOT NULL, session TEXT UNIQUE NOT NULL
  );
  CREATE TABLE discussion_launches(
    connection TEXT PRIMARY KEY, discussion TEXT NOT NULL REFERENCES discussion_runners(discussion) ON DELETE CASCADE,
    request TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0
  );
`;

export class DiscussionLaunches {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  bind(discussion: string, runner: string) {
    this.#db.prepare(`INSERT INTO discussion_runners(discussion,runner,session,storage)
      VALUES(?1,?2,?3,(SELECT storage FROM runner_machines WHERE id=?2))`).run(discussion, runner, randomUUID());
  }

  bindImplementation(discussion: string, runner: string, path: string, revision: string) {
    this.bind(discussion, runner);
    this.#db.prepare("INSERT INTO discussion_sources VALUES(?,?,?)").run(discussion, path, revision);
    this.#db.prepare("INSERT INTO remote_setup(discussion,attempt) VALUES(?,?)").run(discussion, randomUUID());
  }

  implementation(discussion: string) {
    return this.#db.prepare(`SELECT runner,session,storage,attempt,stopping,confirmed FROM remote_setup
      JOIN discussion_runners USING(discussion) WHERE discussion=?`).get(discussion) as
      RunnerPlace & { attempt: string; stopping: number; confirmed: number } | undefined;
  }

  /** Those that can still be on a runner. */
  checkouts(): RemoteCheckout[] {
    return this.#db.prepare(`SELECT discussion,runner,session,storage,
      EXISTS(SELECT 1 FROM remote_setup WHERE remote_setup.discussion=discussion_runners.discussion) AS implementation
      FROM discussion_runners WHERE checkout IS NOT 'removed' ORDER BY rowid`).all().map(row => ({
      discussionId: String(row.discussion), runner: String(row.runner), session: String(row.session),
      storage: row.storage === null ? null : String(row.storage), isImplementation: !!row.implementation,
    }));
  }

  /** The files that the Mac and the runner had in common last. */
  sharedFiles(session: string): SharedFiles {
    const row = this.#db.prepare("SELECT files FROM brainstorm_sync WHERE session=?").get(session);
    return row ? JSON.parse(String(row.files)) : {};
  }

  /** Before a removal is sent. */
  beginRemoval(session: string) {
    this.#db.prepare("UPDATE discussion_runners SET checkout='unsure' WHERE session=?").run(session);
  }

  /** After an answer. A run that has started in the meantime has the last word. */
  endRemoval(session: string, isRemoved: boolean) {
    const ended = this.#db.prepare("UPDATE discussion_runners SET checkout=? WHERE session=? AND checkout='unsure'").run(isRemoved ? "removed" : null, session);
    if (isRemoved && ended.changes) this.#db.prepare("DELETE FROM brainstorm_sync WHERE session=?").run(session);
  }

  #checkout(session: string) {
    return this.#db.prepare("SELECT checkout FROM discussion_runners WHERE session=?").get(session)?.checkout as CheckoutState;
  }

  /** Copies what is only on the runner. Returns the files that are there now, all of which the Mac has as well. */
  async collect({ session }: RunnerPlace, host: Pick<CommandRunner, "brainstorm">, workspace: string, current: () => boolean) {
    return (await syncBrainstorm(this.#db, host, session, workspace, current))?.remote;
  }

  confirmSetup(discussion: string, attempt: string) {
    this.#db.prepare("UPDATE remote_setup SET confirmed=1 WHERE discussion=? AND attempt=?").run(discussion, attempt);
  }

  stopSetup(discussion: string) {
    this.#db.prepare("UPDATE remote_setup SET stopping=1 WHERE discussion=?").run(discussion);
  }

  retrySetup(discussion: string) {
    this.#db.prepare("UPDATE remote_setup SET stopping=0,confirmed=0,attempt=? WHERE discussion=?").run(randomUUID(), discussion);
  }

  updateRevision(discussion: string, revision: string) {
    this.#db.prepare("UPDATE discussion_sources SET revision=? WHERE discussion=?").run(revision, discussion);
  }

  preferences(): RunnerPreference[] {
    return this.#db.prepare("SELECT * FROM runner_preferences").all().map(row => ({
      projectId: row.project ? String(row.project) : null,
      mode: row.mode === "implementation" ? "implementation" : "discussion",
      runner: String(row.runner),
    }));
  }

  prefer({ projectId, mode, runner }: RunnerPreference) {
    if (runner === "inherit") this.#db.prepare("DELETE FROM runner_preferences WHERE project=? AND mode=?").run(projectId, mode);
    else this.#db.prepare("INSERT OR REPLACE INTO runner_preferences VALUES(?,?,?)").run(projectId ?? "", mode, runner);
  }

  machines() {
    return this.#db.prepare("SELECT * FROM runner_machines ORDER BY rowid").all().map(row => ({
      id: String(row.id), name: String(row.name), host: String(row.host), enabled: !!row.enabled,
      ...(row.storage !== null && { storage: String(row.storage) }),
    }));
  }

  add(name: string, host: string) {
    this.#db.prepare("INSERT INTO runner_machines(id,name,host) VALUES(?,?,?)").run(randomUUID(), name, host);
  }

  enable(id: string, enabled: boolean) {
    this.#db.prepare("UPDATE runner_machines SET enabled=? WHERE id=?").run(Number(enabled), id);
  }

  saveStorage(id: string, storage: string | null) {
    this.#db.prepare("UPDATE runner_machines SET storage=? WHERE id=?").run(storage, id);
  }

  stage(request: AgentRun, source: () => DiscussionSource | undefined) {
    if (!this.#db.prepare("SELECT 1 FROM discussion_runners WHERE discussion=?").get(request.discussionId)) return;
    if (!this.#db.prepare("SELECT 1 FROM discussion_sources WHERE discussion=?").get(request.discussionId)) {
      const pinned = source();
      if (pinned) this.#db.prepare("INSERT INTO discussion_sources VALUES(?,?,?)")
        .run(request.discussionId, pinned.path, pinned.revision);
    }
    this.#db.prepare(`INSERT INTO discussion_launches(connection,discussion,request)
      SELECT ?,discussion,? FROM discussion_runners WHERE discussion=?`)
      .run(request.connectionId!, JSON.stringify(request), request.discussionId);
  }

  resume(connection: string): AgentRun | undefined {
    const row = this.#db.prepare("SELECT request FROM discussion_launches WHERE connection=?").get(connection);
    return row && JSON.parse(String(row.request));
  }

  connect(request: AgentRun, runners: DiscussionRunners | undefined, receive: (message: AgentMessage) => void,
    reportContact: (connected: boolean) => void): AgentConnection | undefined {
    const id = request.connectionId;
    if (!id) return;
    const row = this.#db.prepare(`SELECT runner,session,storage,confirmed,path,revision FROM discussion_launches
      JOIN discussion_runners USING(discussion) LEFT JOIN discussion_sources USING(discussion) WHERE connection=?`).get(id);
    if (!row) return;
    const session = String(row.session);
    const place = { runner: String(row.runner), session, storage: row.storage === null ? null : String(row.storage) };
    const implementation = !!this.implementation(request.discussionId);
    const workspace = !implementation && request.brainstormFolder;
    const tools = [request.tool, ...(request.historyTools ?? []), request.coordinationTool, request.studioTool]
      .filter(tool => tool !== undefined);
    const answers = new Map<string, boolean>();
    if (!request.resume) {
      // Staging happens before the core opens the brief. Retain the final
      // workspace and thread base locally so recovery can import the edits.
      const saved = { ...request };
      delete saved.tool;
      delete saved.historyTools;
      delete saved.coordinationTool;
      delete saved.studioTool;
      this.#db.prepare("UPDATE discussion_launches SET request=? WHERE connection=?").run(JSON.stringify(saved), id);
    }
    let conflicts: string[] = [];
    let known = !!row.confirmed;
    // Only then is a problem with the runner no reason to wait for the outcome of an earlier launch.
    let isUnsent = !request.resume;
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
        reportContact(connected);
      }
      online = connected;
    };

    const sync = async () => {
      if (!runners) throw Error("Runner unavailable");
      const host = await runners.resolve(place);
      if (closed) return;
      let result = await host.status(id, cursor);
      if (!result) isUnsent = true;
      if (closed) return;
      if (stopped) {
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
          const claimed = this.#db.prepare("INSERT OR IGNORE INTO remote_tool_results VALUES(?,?,NULL)").run(id, call.id);
          if (claimed.changes) {
            const tool = tools.find(t => t.name === call.name);
            const response = tool?.call(call.input) ?? { text: "Tool unavailable in this run", isError: true };
            this.#db.prepare("UPDATE remote_tool_results SET response=? WHERE connection=? AND call_id=?")
              .run(JSON.stringify(response), id, call.id);
          }
          const saved = this.#db.prepare("SELECT response FROM remote_tool_results WHERE connection=? AND call_id=?").get(id, call.id);
          await host.reply(id, call.id, saved?.response ? JSON.parse(String(saved.response)) :
            { text: "Interrupted tool call. Check its result before retrying.", isError: true });
        }
      } else if (!result && !known) {
        const source = row.path ? { path: String(row.path), revision: String(row.revision), implementation } : undefined;
        // From here on, a checkout that was removed can be there again.
        this.#db.prepare("UPDATE discussion_runners SET checkout='unsure' WHERE session=? AND checkout='removed'").run(session);
        const launch = await runners.prepare(place, request.selection, request.prompt, source);
        if (closed || stopped) return;
        if (typeof launch === "string") {
          isUnsent = false;
          result = await host.start({ id, session, command: launch });
        } else {
          if (!host.startAgent) throw new RunnerAccountError("check-failed");
          const isDelivered = await deliverAttachments({ host, session, brainstorm: !!workspace, files: request.attachments ?? [],
            read: runners.readAttachment, current: () => !closed && !stopped, onProgress: () => contact(true) });
          if (!isDelivered) return;
          let prompt = [request.briefEdit, request.prompt].filter(Boolean).join("\n\n");
          if (workspace) {
            await syncBrainstorm(this.#db, host, session, workspace, () => !closed && !stopped, this.#checkout(session) !== null);
            if (closed || stopped) return;
            prompt = ["Use brief/brief.md for the discussion brief. Keep the existing brief format. For a Studio mockup create studio/<design>/<version>/index.html and design.json with a title in the same folder.",
              request.briefEdit, request.studioNote, request.prompt].filter(Boolean).join("\n\n");
          }
          if (host.reply) {
            prompt = "Use Octave's request_decision tool when a user decision is required. Respect denials and keep sandbox restrictions.\n\n" + prompt;
            for (const tool of tools) tool.onOffered();
          }
          isUnsent = false;
          result = await host.startAgent({ id, session, agent: launch.agent, prompt, implementation, brainstorm: !!workspace,
            ...(host.reply && { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }),
            conversation: request.session.id, resume: request.session.providerSessionId !== null,
            model: request.selection.modelId, effort: request.selection.thinkingId });
        }
      }
      if (!result) throw Error("Previously confirmed launch missing");
      if (!closed && workspace && host.brainstorm && !result.neverStarted &&
          ["completed", "failed", "cancelled"].includes(result.state)) {
        conflicts = (await syncBrainstorm(this.#db, host, session, workspace, () => !closed))?.conflicts ?? [];
      }
      return result;
    };

    const poll = async () => {
      if (closed) return;
      let status: Status | undefined;
      try {
        status = await sync();
      } catch (error) {
        if (closed) return;
        const undelivered = undeliveredBy(error, request.attachments);
        if (undelivered && !known && isUnsent && !stopped) {
          contact(true);
          return receive({ type: "failed", code: "attachment-undelivered", undelivered, isUnsent: true, sequence: cursor + 1 });
        } else if ((error instanceof MissingSource || error instanceof RunnerSetupError) && !known && isUnsent && !stopped) {
          contact(true);
          return receive({ type: "failed", code: "start-failed", isUnsent: true, sequence: cursor + 1 });
        } else if (error instanceof RunnerAccountError) {
          contact(true);
          if (!stopped) return receive({ type: "failed", code: error.problem === "account-signed-out" ? "signed-out" : "billing-unclear",
            accountProblem: error.problem, isUnsent: true, sequence: cursor + 1 });
        } else contact(false);
      }
      if (closed) return;
      if (status) {
        contact(true);
        if (!known) {
          this.#db.prepare("UPDATE discussion_launches SET confirmed=1 WHERE connection=?").run(id);
          // The worker removes nothing that a run uses.
          this.#db.prepare("UPDATE discussion_runners SET checkout=NULL WHERE session=?").run(session);
          known = true;
        }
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
      waitsForRemoteStop: true,
      detach, close: detach,
      cancel() { stopped = true; },
      answer(requestId, decision) {
        if (requestId.startsWith(id + ":")) answers.set(requestId.slice(id.length + 1), decision === "allow");
      },
    };
  }
}
