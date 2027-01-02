import type { Attachment, RunnerPreference } from "@octave/contracts";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { syncBrainstorm } from "./brainstorm.ts";
import type { SharedFiles } from "./command.ts";
import type { AgentConnection, AgentRun } from "../agent.ts";
import { withoutTools } from "../run-output.ts";
import type { SteerableMessage } from "../steering.ts";
import type { CommandRunner, RunnerPlace } from "./command.ts";
import { followOldRun } from "./old-run.ts";
import { RemoteRun } from "./remote-run.ts";

export interface DiscussionSource { path: string; revision: string; implementation?: boolean }
export class MissingSource extends Error {}

export interface DiscussionRunners {
  resolve(place: RunnerPlace): CommandRunner | Promise<CommandRunner>;
  pin?(paths: string[]): DiscussionSource | undefined;
  /** Checks the subscription and puts the pinned checkout there. Only for a run that has not begun. */
  prepare(place: RunnerPlace, selection: AgentRun["selection"], source: DiscussionSource | undefined): Promise<void>;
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

/** Runs that began before this have the kind `worker`. */
export const remoteRunMigration = `
  ALTER TABLE discussion_launches ADD COLUMN kind TEXT NOT NULL DEFAULT 'worker' CHECK (kind IN ('worker', 'agent'));
  ALTER TABLE discussion_launches ADD COLUMN cleaned INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE discussion_launches ADD COLUMN folders TEXT;
  ALTER TABLE discussion_launches ADD COLUMN note TEXT;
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
  /** That can still hear something from a runner. */
  readonly #runs = new Set<RemoteRun>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  bind(discussion: string, runner: string, session: string = randomUUID()) {
    this.#db.prepare(`INSERT INTO discussion_runners(discussion,runner,session,storage)
      VALUES(?1,?2,?3,(SELECT storage FROM runner_machines WHERE id=?2))`).run(discussion, runner, session);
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
    this.#db.prepare(`INSERT INTO discussion_launches(connection,discussion,request,kind)
      SELECT ?,discussion,?,'agent' FROM discussion_runners WHERE discussion=?`)
      .run(request.connectionId!, JSON.stringify(request), request.discussionId);
  }

  resume(connection: string): AgentRun | undefined {
    const row = this.#db.prepare("SELECT request FROM discussion_launches WHERE connection=?").get(connection);
    return row && JSON.parse(String(row.request));
  }

  connect(request: AgentRun, runners: DiscussionRunners | undefined, receive: (message: SteerableMessage) => void,
    contact: (connected: boolean) => void, onLeft: (runner: string) => void, prepareTools?: (host: CommandRunner, session: string) => Promise<void>): AgentConnection | undefined {
    const id = request.connectionId;
    if (!id) return;
    const row = this.#db.prepare(`SELECT runner,session,storage,confirmed,kind,path,revision FROM discussion_launches
      JOIN discussion_runners USING(discussion) LEFT JOIN discussion_sources USING(discussion) WHERE connection=?`).get(id);
    if (!row) return;
    const session = String(row["session"]);
    const place = { runner: String(row["runner"]), session, storage: row["storage"] === null ? null : String(row["storage"]) };
    const isImplementation = !!this.implementation(request.discussionId);
    const confirm = () => {
      this.#db.prepare("UPDATE discussion_launches SET confirmed=1 WHERE connection=?").run(id);
      // The worker removes nothing that a run uses.
      this.#db.prepare("UPDATE discussion_runners SET checkout=NULL WHERE session=?").run(session);
    };
    const options = { db: this.#db, run: request, id, place, isConfirmed: !!row["confirmed"], isImplementation, confirm, runners, receive, contact };
    if (row["kind"] === "worker") return followOldRun(options);
    if (!request.resume) {
      // Staging happens before the core opens the brief. Retain the final
      // workspace and thread base locally so recovery can import the edits.
      this.#db.prepare("UPDATE discussion_launches SET request=? WHERE connection=?").run(JSON.stringify(withoutTools(request)), id);
    }
    const run = new RemoteRun({
      ...options,
      source: row["path"] ? { path: String(row["path"]), revision: String(row["revision"]), implementation: isImplementation } : undefined,
      prepareTools: isImplementation ? prepareTools : undefined,
      mayBeNew: () => this.#checkout(session) !== null,
      onLeft: () => {
        this.#runs.delete(run);
        onLeft(place.runner);
      },
    });
    this.#runs.add(run);
    return run;
  }

  /** Runs whose journal can still be on a runner, also those that somebody follows. */
  ended(): (RunnerPlace & { connection: string; discussionId: string })[] {
    return this.#db.prepare(`SELECT connection,discussion,runner,session,storage FROM discussion_launches
      JOIN discussion_runners USING(discussion) WHERE kind='agent' AND cleaned=0 ORDER BY discussion_launches.rowid`).all().map((row) => ({
      connection: String(row["connection"]), discussionId: String(row["discussion"]), runner: String(row["runner"]), session: String(row["session"]),
      storage: row["storage"] === null ? null : String(row["storage"]),
    }));
  }

  /** Where the session of a discussion is, also before its first run. */
  placeOf(discussion: string) {
    return this.#db.prepare("SELECT runner,session,storage FROM discussion_runners WHERE discussion=?").get(discussion) as RunnerPlace | undefined;
  }

  runnerOf(discussion: string) {
    const row = this.#db.prepare("SELECT runner FROM discussion_runners WHERE discussion=?").get(discussion);
    return row && String(row["runner"]);
  }

  /** Runners on which agents have worked. One that is turned off is left alone. */
  usedRunners() {
    return this.#db.prepare(`SELECT id FROM runner_machines WHERE enabled=1 AND EXISTS(
      SELECT 1 FROM discussion_launches JOIN discussion_runners USING(discussion) WHERE runner=runner_machines.id)`).all().map((row) => String(row["id"]));
  }

  markCleaned(connection: string) {
    this.#db.prepare("UPDATE discussion_launches SET cleaned=1 WHERE connection=?").run(connection);
  }

  /** Before the database is closed. The agents go on. */
  close() {
    for (const run of this.#runs) run.detach();
    this.#runs.clear();
  }
}
