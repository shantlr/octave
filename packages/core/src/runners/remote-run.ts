import type { DatabaseSync } from "node:sqlite";
import type { Attachment, Decision, UndeliveredAttachment } from "@octave/contracts";
import { splitAttachments } from "@octave/contracts";
import type { AgentMessage, AgentRun, AgentTool } from "../agent.ts";
import { callTool, OutputReader, toolsOf, type FromRun, type ToolReply, type ToRun } from "../run-output.ts";
import type { SteerableConnection, SteerableMessage } from "../steering.ts";
import { AttachmentError, deliverAttachments, undeliveredBy } from "./attachments.ts";
import { syncBrainstorm } from "./brainstorm.ts";
import { ProjectToolsError, RunnerAccountError, RunnerRuntimeError, RunnerSetupError, type AgentRunner, type CommandRunner, type RunnerPlace, type RunStream } from "./command.ts";
import { MissingSource, type DiscussionRunners, type DiscussionSource } from "./discussions.ts";

type AgentHost = CommandRunner & AgentRunner;

/** Where the session is on the runner, and which folders of this Mac that is. */
interface Folders {
  project: string;
  workspace: string;
  mac: { project?: string; workspace?: string };
}

/** Text of Octave that belongs before the message with the number `at`. It moves everything after that by one. */
interface Note {
  at: number;
  text: string;
}

export interface RemoteRunOptions {
  db: DatabaseSync;
  run: AgentRun;
  id: string;
  place: RunnerPlace;
  source: DiscussionSource | undefined;
  /** The runner has said that it began. */
  isConfirmed: boolean;
  isImplementation: boolean;
  /** For an implementation: installs what its checkout asks for. Throws `ProjectToolsError` when something is missing. */
  prepareTools?: ((host: CommandRunner, session: string) => Promise<void>) | undefined;
  /** The checkout can have been removed since the last run. */
  mayBeNew: () => boolean;
  confirm: () => void;
  runners: DiscussionRunners | undefined;
  receive: (message: SteerableMessage) => void;
  contact: (isConnected: boolean) => void;
  /** Nobody follows the run any more, and its journal or its programs can still be on the runner. */
  onLeft: () => void;
}

interface Outgoing {
  /** Missing for a message from before Octave started. It never goes out again, but the runner may have it. */
  text?: string;
  files: Attachment[];
  isReady: boolean;
  undelivered?: UndeliveredAttachment;
  /** On this connection. */
  isSent: boolean;
}

type Final = Extract<AgentMessage, { type: "completed" | "cancelled" | "failed" | "paused" }>;
const isFinal = (message: SteerableMessage): message is Final => ["completed", "cancelled", "failed", "paused"].includes(message.type);

const quickly = 1000;
const slowly = 5000;

const canRunAgents = (host: CommandRunner): host is AgentHost => !!host.follow && !!host.prepareAgent && !!host.startRun && !!host.runState && !!host.cancelRun;

export async function agentHost(runners: DiscussionRunners | undefined, place: RunnerPlace) {
  const host = await runners?.resolve(place);
  if (!host || !canRunAgents(host)) throw new Error("Runner unavailable");
  return host;
}

/**
 * One run on a runner. The program there is the one that runs agents on this Mac. It keeps a journal, and goes on by itself while
 * the connection is gone. So everything that is sent from here can be sent again, and everything there is read again after a restart.
 */
export class RemoteRun implements SteerableConnection {
  readonly source = "live";
  readonly waitsForRemoteStop = true;
  readonly #options: RemoteRunOptions;
  readonly #reader: OutputReader;
  /** In the order in which they were written. */
  readonly #outgoing = new Map<string, Outgoing>();
  readonly #answers = new Map<string, Decision>();
  #folders: Folders | undefined;
  #note: Note | undefined;
  #stream: RunStream | undefined;
  #timer: NodeJS.Timeout | undefined;
  #cursor = 0;
  /** Of the last message, with the note. */
  #sequence = 0;
  #state: "open" | "closing" | "gone" = "open";
  #isConfirmed: boolean;
  /** It is certain that the agent has nothing, so a problem ends the run instead of waiting for the runner. */
  #isUnsent: boolean;
  #isStopped = false;
  #isOnline: boolean | undefined;
  /** The agent itself has no connection to its provider. */
  #isAgentOffline = false;
  #isSending = false;
  #hasEnded = false;
  #failures = 0;
  #stumbles = 0;
  /** The end of a brainstorm, and what followed. Octave has the files of the agent before it says that the reply is finished. */
  #held: SteerableMessage[] | undefined;

  constructor(options: RemoteRunOptions) {
    this.#options = options;
    const { run, db, id } = options;
    this.#isConfirmed = options.isConfirmed;
    this.#isUnsent = !run.resume;
    this.#reader = new OutputReader(run, { receive: options.receive, call: (tool, input, output) => this.#call(tool, input, output) });
    for (const submissionId of run.resume?.pending ?? []) this.#outgoing.set(submissionId, { files: [], isReady: true, isSent: false });
    const row = db.prepare("SELECT folders, note FROM discussion_launches WHERE connection=?").get(id);
    if (row?.["folders"]) this.#folders = JSON.parse(String(row["folders"]));
    if (row?.["note"]) this.#note = JSON.parse(String(row["note"]));
    queueMicrotask(() => void this.#work());
  }

  get pendingSteers() {
    return [...this.#reader.pending];
  }

  steer(submissionId: string, text: string) {
    this.#outgoing.set(submissionId, { text, files: splitAttachments(text).files, isReady: false, isSent: false });
    this.#reader.pending.add(submissionId);
    void this.#sendMessages();
  }

  answer(requestId: string, decision: Decision) {
    this.#answers.set(requestId, decision);
    this.#send({ type: "answer", id: requestId, decision });
  }

  cancel() {
    this.#isStopped = true;
    // Before everything else that still waits here.
    this.#send({ type: "cancel" });
    void this.#sendMessages();
    if (!this.#stream && !this.#isWorking) this.#soon(0);
  }

  close() {
    if (this.#state !== "open") return;
    this.#state = "closing";
    clearTimeout(this.#timer);
    if (this.#stream) this.#send({ type: "close" });
    else this.#leave();
  }

  detach() {
    this.#state = "gone";
    clearTimeout(this.#timer);
    this.#stream?.close();
  }

  #leave() {
    this.#state = "gone";
    this.#stream?.close();
    this.#options.onLeft();
  }

  #send(message: ToRun) {
    this.#stream?.send(message);
  }

  #contact(isOnline: boolean) {
    if (this.#isOnline === isOnline) return;
    this.#isOnline = isOnline;
    this.#options.runners?.contact?.(this.#options.run.discussionId, isOnline);
    // What the agent said about its own connection still holds.
    this.#options.contact(isOnline && !this.#isAgentOffline);
  }

  #soon(delay = this.#options.runners?.pollMs ?? (this.#failures > 2 ? slowly : quickly)) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#work(), delay);
  }

  #isWorking = false;

  /** Goes on with the next step, and comes back later when the runner cannot be reached. */
  async #work() {
    if (this.#isWorking || this.#stream || this.#state !== "open") return;
    this.#isWorking = true;
    try {
      const host = await agentHost(this.#options.runners, this.#options.place);
      if (this.#state !== "open") return;
      if (!this.#isConfirmed && !(await this.#begin(host))) return;
      if (this.#state === "open") this.#follow(host);
    } catch (error) {
      if (this.#state === "open" && !this.#endBefore(error)) this.#failed();
    } finally {
      this.#isWorking = false;
      if (this.#state === "open" && !this.#stream && !this.#hasEnded) this.#soon();
    }
  }

  #failed() {
    this.#failures++;
    // One lost connection is often back at once.
    if (this.#failures > 1 || !this.#isOnline) this.#contact(false);
  }

  /** Returns true when the run has begun, and false when it is over or not wanted any more. */
  async #begin(host: AgentHost) {
    const { id } = this.#options;
    let state = this.#isUnsent ? null : await host.runState(id);
    if (state === null) this.#isUnsent = true;
    if (this.#isStopped && state !== "started") {
      state = await host.cancelRun(id);
      if (state === "cancelled") {
        this.#contact(true);
        this.#end({ type: "cancelled", isUnsent: true });
        return false;
      }
    }
    if (state === null || state === "starting") {
      const run = await this.#prepare(host);
      if (!run) return false;
      this.#isUnsent = false;
      state = await host.startRun(run);
      if (state === "session-lost") this.#isUnsent = true;
    }
    this.#contact(true);
    if (state !== "started") {
      this.#end(state === "cancelled" ? { type: "cancelled", isUnsent: true } : { type: "failed", code: "session-lost", isUnsent: true });
      return false;
    }
    this.#isConfirmed = true;
    this.#options.confirm();
    return true;
  }

  /** Everything that has to be on the runner before the agent. Undefined when the run is not wanted any more. */
  async #prepare(host: AgentHost) {
    const { db, run, id, place: { session }, source, runners, isImplementation, mayBeNew } = this.#options;
    const isWanted = () => this.#state === "open" && !this.#isStopped;
    const workspace = isImplementation ? undefined : run.brainstormFolder;
    // From here on, a checkout that was removed can be there again.
    db.prepare("UPDATE discussion_runners SET checkout='unsure' WHERE session=? AND checkout='removed'").run(session);
    await runners!.prepare(this.#options.place, run.selection, source);
    if (!isWanted()) return undefined;
    await this.#options.prepareTools?.(host, session);
    if (!isWanted()) return undefined;
    const { project, workspace: folder } = await host.prepareAgent(session);
    this.#folders = { project, workspace: folder, mac: { ...(source && { project: source.path }), ...(workspace && { workspace }) } };
    db.prepare("UPDATE discussion_launches SET folders=? WHERE connection=?").run(JSON.stringify(this.#folders), id);
    if (!isWanted() || !(await deliverAttachments({ host, session, brainstorm: !!workspace, files: run.attachments ?? [],
      read: runners!.readAttachment, current: isWanted, onProgress: () => this.#contact(true) }))) return undefined;
    if (workspace) await syncBrainstorm(db, host, session, workspace, isWanted, mayBeNew());
    if (!isWanted()) return undefined;
    return { id, session, kind: isImplementation ? "implementation" as const : workspace ? "brainstorm" as const : "discussion" as const, run: this.#runFor(this.#folders) };
  }

  /** Only what the agent needs, with the folders of the runner. Settings of the app and texts about it stay here. */
  #runFor(folders: Folders): AgentRun {
    const { run, isImplementation } = this.#options;
    const workspace = !isImplementation && run.brainstormFolder;
    const prompt = [
      ...(run.octie ? ["Read the prepared checkouts only with read_octie_file. Assigned folders "+JSON.stringify(run.octieRemoteRoots??[folders.project])] : workspace ? [`Work in this discussion folder only. The project is read-only at ${folders.project}. Never edit it.\nUse Octave's request_decision tool when a user decision is required. Respect denials and keep sandbox restrictions.`,
        "Use brief/brief.md for the discussion brief. Keep the existing brief format. For a Studio mockup create studio/<design>/<version>/index.html and design.json with a title in the same folder. When a flow is shown, a screen without a proposed change gets \"role\":\"context\" in its design.json."]
        : ["Use Octave's request_decision tool when a user decision is required. Respect denials and keep sandbox restrictions."]),
      run.briefEdit, workspace && run.studioNote, run.prompt,
    ].filter(Boolean).join("\n\n");
    const definition = ({ name, title, description, inputSchema, readOnly }: AgentTool) => ({ name, title, description: this.#onRunner(description), inputSchema, ...(readOnly !== undefined && { readOnly }) }) as AgentTool;
    const { runId, discussionId, submissionId, origin, selection, session } = run;
    return {
      connectionId: this.#options.id, runId, discussionId, submissionId, origin, selection, session, handoff: null, prompt: this.#onRunner(prompt),
      ...(run.octie && {octie:true as const,octieRemoteRoots:run.octieRemoteRoots??[folders.project]}),
      ...(workspace && { brainstormFolder: folders.workspace }),
      ...(isImplementation && { workspace: { path: folders.project, gitFolders: [] } }),
      historyTools: toolsOf(run).map(definition),
    };
  }

  /** A path of this Mac says nothing there. */
  #onRunner(text: string) {
    if (!this.#folders) return text;
    const { mac, project, workspace } = this.#folders;
    const pairs = [[mac.workspace, workspace], [mac.project, project]].filter((pair): pair is [string, string] => !!pair[0]).sort(([a], [b]) => b.length - a.length);
    return pairs.reduce((result, [from, to]) => result.replace(new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w-])", "g"), () => to), text);
  }

  /** Ends a run that never began, when the reason is certain. */
  #endBefore(error: unknown) {
    if (this.#isConfirmed || !this.#isUnsent || this.#isStopped) return false;
    const undelivered = undeliveredBy(error, this.#options.run.attachments);
    if (undelivered) this.#fail({ code: "attachment-undelivered", undelivered });
    else if (error instanceof RunnerRuntimeError) this.#fail({ code: "runner-setup", runnerSetup: error.issue });
    else if (error instanceof ProjectToolsError) this.#fail({ code: "tools-missing" });
    else if (error instanceof RunnerAccountError) this.#fail({ code: error.problem === "account-signed-out" ? "signed-out" : "billing-unclear", accountProblem: error.problem });
    else if (error instanceof MissingSource || error instanceof RunnerSetupError) this.#fail({ code: "start-failed" });
    else return false;
    return true;
  }

  #fail(reason: Omit<Extract<AgentMessage, { type: "failed" }>, "type" | "sequence" | "isUnsent">) {
    this.#contact(true);
    this.#end({ type: "failed", ...reason, isUnsent: true });
  }

  /** The agent never began, so there is nobody else who could say what happens. */
  #end(message: { type: "cancelled"; isUnsent: true } | Omit<Extract<AgentMessage, { type: "failed" }>, "sequence">) {
    this.#hasEnded = true;
    for (const [submissionId, { undelivered }] of [...this.#outgoing]) this.#pass({ type: "steer-returned", submissionId, ...(undelivered && { undelivered }), sequence: this.#next() });
    this.#pass({ ...message, sequence: this.#next() });
  }

  #next() {
    return Math.max(this.#sequence, this.#options.run.resume?.sequence ?? 0) + 1;
  }

  #follow(host: AgentHost) {
    let hasHeard = false;
    const stream = host.follow(this.#options.id, (message) => {
      if (this.#stream !== stream || this.#state === "gone") return;
      if (!hasHeard) this.#failures = 0;
      hasHeard = true;
      if (this.#state === "open") this.#contact(true);
      try {
        this.#hear(message, host);
      } catch {
        this.#stumble();
      }
    }, () => {
      if (this.#stream !== stream || this.#state === "gone") return;
      this.#stream = undefined;
      for (const message of this.#outgoing.values()) message.isSent = false;
      if (this.#state === "closing") return this.#leave();
      if (hasHeard) return this.#soon(0);
      this.#failed();
      this.#soon();
    });
    this.#stream = stream;
    stream.send({ type: "from", after: this.#cursor });
    if (this.#isStopped) stream.send({ type: "cancel" });
    for (const [id, decision] of this.#answers) stream.send({ type: "answer", id, decision });
    void this.#sendMessages();
  }

  /** A message could not be saved. It comes again from the runner, and only when that does not help, this run is lost and not the whole core. */
  #stumble() {
    this.#stream?.close();
    this.#stream = undefined;
    this.#held = undefined;
    // What was saved is only a repetition.
    this.#cursor = 0;
    for (const message of this.#outgoing.values()) message.isSent = false;
    if (this.#state !== "open") return this.#leave();
    if (++this.#stumbles < 4) return this.#soon();
    try {
      this.#options.receive({ type: "disconnected" });
    } catch {
      // Its record cannot be written either. The next start settles it.
      this.detach();
    }
  }

  #hear(message: FromRun, host: AgentHost) {
    if (message.type === "removed") {
      this.#stream?.close();
      this.#stream = undefined;
      const wasOpen = this.#state === "open";
      this.#options.db.prepare("UPDATE discussion_launches SET cleaned=1 WHERE connection=?").run(this.#options.id);
      this.#state = "gone";
      // Its programs may not be needed any more.
      this.#options.onLeft();
      // Somebody emptied the runner, and what the agent did last is not known.
      if (wasOpen) this.#options.receive({ type: "disconnected" });
      return;
    }
    if (this.#state !== "open" || message.type === "alive") return;
    if (message.type === "done") {
      if (this.#held) void this.#bringFiles(host).catch(() => this.#stumble());
      else this.#finish();
      return;
    }
    const { id, body, isAnswered } = message;
    // Everything after the last one comes again after a lost connection.
    if (id <= this.#cursor) return;
    if (body.type === "message") this.#read(body.message);
    // The quota belongs to the account on the runner, and the approvals to its own rules.
    else if (!isAnswered && (body.type === "call" || body.type === "offered")) {
      this.#send({ type: "result", id, result: this.#answerTo(id, body) });
    }
    this.#cursor = id;
  }

  #answerTo(id: number, body: Parameters<OutputReader["answer"]>[1]): ToolReply {
    const reply = this.#reader.answer(id, body);
    return { ...reply, text: this.#onRunner(reply.text) };
  }

  /** Claims the call before it happens. A crash in the middle must never repeat what a tool did. */
  #call(tool: AgentTool | undefined, input: unknown, output: number): ToolReply {
    const { db, id } = this.#options;
    const key = String(output);
    if (db.prepare("INSERT OR IGNORE INTO remote_tool_results VALUES(?,?,NULL)").run(id, key).changes) {
      const reply = callTool(tool, input);
      db.prepare("UPDATE remote_tool_results SET response=? WHERE connection=? AND call_id=?").run(JSON.stringify(reply.image ? { text: reply.text, isError: false } : reply), id, key);
      return reply;
    }
    const saved = db.prepare("SELECT response FROM remote_tool_results WHERE connection=? AND call_id=?").get(id, key)?.["response"];
    if (tool?.name === "read_session" && (input as { section?: string } | null)?.section === "image") return callTool(tool, input);
    return saved ? JSON.parse(String(saved)) : { text: "Interrupted tool call. Check its result before retrying.", isError: true };
  }

  #read(message: SteerableMessage) {
    if (this.#held) {
      this.#held.push(message);
      // The agent goes on with a message that came last, so its files are not final.
      if (message.type === "steer-read" && message.startsRun) this.#release();
      return;
    }
    const isNew = "sequence" in message && message.sequence + this.#shiftOf(message.sequence) > (this.#options.run.resume?.sequence ?? 0);
    // Until its programs are gone, the agent still has the checkout, and its files are not here.
    if (isNew && isFinal(message)) {
      this.#held = [message];
      return;
    }
    this.#deliver(message);
  }

  #shiftOf(sequence: number) {
    return this.#note && sequence >= this.#note.at ? 1 : 0;
  }

  #deliver(message: SteerableMessage) {
    if (!("sequence" in message)) return this.#pass(message);
    if (message.sequence === this.#note?.at) this.#pass({ type: "text", text: this.#note.text, sequence: message.sequence });
    this.#pass({ ...message, sequence: message.sequence + this.#shiftOf(message.sequence) });
  }

  #pass(message: SteerableMessage) {
    if (this.#state !== "open") return;
    if ("sequence" in message) this.#sequence = message.sequence;
    if ("submissionId" in message) this.#outgoing.delete(message.submissionId);
    if (message.type === "connection") this.#isAgentOffline = message.state !== "connected";
    if (message.type === "steer-read" && message.startsRun) this.#hasEnded = false;
    if (isFinal(message) || message.type === "disconnected") this.#hasEnded = true;
    const isKnown = "sequence" in message && message.sequence <= (this.#options.run.resume?.sequence ?? 0);
    this.#reader.message(message);
    // The outage of the runner that was saved before the restart is over, and this one may not be.
    if (isKnown && message.type === "connection") this.#options.contact(!this.#isAgentOffline);
  }

  #release() {
    const messages = this.#held ?? [];
    this.#held = undefined;
    messages.forEach((message) => this.#deliver(message));
  }

  #isBringing = false;

  async #bringFiles(host: AgentHost) {
    // After a lost connection, the runner says again that it is done.
    if (this.#isBringing) return;
    this.#isBringing = true;
    try {
      await this.#syncAndEnd(host);
    } finally {
      this.#isBringing = false;
    }
  }

  async #syncAndEnd(host: AgentHost) {
    const { db, id, run, place, isImplementation } = this.#options;
    const isWanted = () => this.#state === "open";
    const hasFiles = !isImplementation && run.brainstormFolder !== undefined;
    for (let attempt = 0; hasFiles && this.#held && isWanted() && !this.#note; attempt++) {
      try {
        const synced = await syncBrainstorm(db, host, place.session, run.brainstormFolder!, isWanted);
        if (!synced) return;
        const end = this.#held.find(isFinal)!;
        if (synced.conflicts.length > 0) {
          this.#note = { at: end.sequence, text: `\n\nOctave found conflicting edits in ${synced.conflicts.join(", ")}. Both versions and deletion decisions are saved in ${run.brainstormFolder}/sync-conflicts.` };
          // Saved first, so that a restart counts the same.
          db.prepare("UPDATE discussion_launches SET note=? WHERE connection=?").run(JSON.stringify(this.#note), id);
        }
        break;
      } catch {
        if (attempt > 0) this.#contact(false);
        await new Promise((resolve) => setTimeout(resolve, this.#options.runners?.pollMs ?? quickly));
      }
    }
    if (!isWanted() || !this.#held) return;
    this.#contact(true);
    this.#release();
    this.#finish();
  }

  /** The program is done. Only a message that is on its way can still get an answer. */
  #finish() {
    if (!this.#hasEnded) this.#pass({ type: "disconnected" });
  }

  /** One after the other, so that the agent reads them in their order. Each one can go out again, because the runner takes it once. */
  async #sendMessages() {
    if (this.#isSending) return;
    this.#isSending = true;
    try {
      for (;;) {
        const next = [...this.#outgoing].find(([, { isSent }]) => !isSent);
        if (!next || !this.#stream || this.#state !== "open") return;
        const [id, message] = next;
        if (!this.#isStopped && !message.isReady && !(await this.#bringAttachments(message))) return;
        const stream = this.#stream as RunStream | undefined;
        if (!stream || !this.#outgoing.has(id)) continue;
        message.isSent = true;
        // The runner keeps its own answer for one that it has already.
        if (this.#isStopped || message.text === undefined || message.undelivered) stream.send({ type: "return", id, ...(message.undelivered && { undelivered: message.undelivered }) });
        else stream.send({ type: "steer", id, text: this.#onRunner(message.text) });
      }
    } finally {
      this.#isSending = false;
    }
  }

  /** False when the connection was lost. The next one goes on. */
  async #bringAttachments(message: Outgoing) {
    const { runners, place, run, isImplementation } = this.#options;
    try {
      const host = await agentHost(runners, place);
      await deliverAttachments({ host, session: place.session, brainstorm: !isImplementation && !!run.brainstormFolder, files: message.files,
        read: runners!.readAttachment, current: () => this.#state === "open" && !this.#isStopped, onProgress: () => {} });
    } catch (error) {
      const undelivered = undeliveredBy(error, message.files);
      if (!(error instanceof AttachmentError) && !undelivered) {
        // Only the files failed. The stream may still be there, and would not look again by itself.
        setTimeout(() => void this.#sendMessages(), this.#options.runners?.pollMs ?? quickly);
        return false;
      }
      message.undelivered = undelivered!;
    }
    message.isReady = true;
    return true;
  }
}
