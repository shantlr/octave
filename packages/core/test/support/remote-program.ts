import type { AgentRunner, NewRemoteRun, RemoteRunState } from "../../src/runners/command.ts";
import type { FromRun, RunOutput, ToRun } from "../../src/run-output.ts";
import type { SteerableMessage } from "../../src/steering.ts";

/** The program of one run on a runner, in memory: it keeps what it said, and takes each message once. A test plays its agent. */
export class RemoteProgram implements AgentRunner {
  tidy: NonNullable<AgentRunner["tidy"]> = async () => [];
  readonly folders = { project: "/runner/session", workspace: "/runner/brainstorm" };
  /** Everything that arrived, also what came twice. */
  readonly received: ToRun[] = [];
  readonly outputs: { body: RunOutput; result?: unknown }[] = [];
  readonly started: NewRemoteRun[] = [];
  readonly cancelled = new Set<string>();
  state: RemoteRunState | null = null;
  isReachable = true;
  isDone = false;
  isRemoved = false;
  streams = 0;
  /** Instead of the plain start. */
  onStart: ((request: NewRemoteRun) => RemoteRunState | Promise<RemoteRunState>) | undefined;
  onPrepare: (() => void) | undefined;
  #sequence = 0;
  readonly #open = new Set<{ after: number | undefined; send: (message: FromRun) => void; drop: () => void }>();

  #reach() {
    if (!this.isReachable) throw new Error("SSH disconnected");
  }

  async prepareAgent() {
    this.#reach();
    this.onPrepare?.();
    return this.folders;
  }

  async startRun(request: NewRemoteRun) {
    this.#reach();
    if (this.state) return this.state;
    // As over a real connection, where only the text of it arrives.
    this.started.push(structuredClone(JSON.parse(JSON.stringify(request))));
    this.state = "started";
    this.state = (await this.onStart?.(request)) ?? "started";
    return this.state;
  }

  async runState() {
    this.#reach();
    return this.state;
  }

  async cancelRun(id: string) {
    this.#reach();
    if (this.state !== "started") this.cancelled.add(id);
    return (this.state ??= "cancelled");
  }

  follow(_id: string, onMessage: (message: FromRun) => void, onClosed: () => void) {
    this.streams += 1;
    const stream = { after: undefined as number | undefined, send: onMessage, drop: () => this.#open.delete(stream) && onClosed() };
    this.#open.add(stream);
    if (!this.isReachable) queueMicrotask(stream.drop);
    return {
      send: (message: ToRun) => void queueMicrotask(() => this.isReachable && this.#open.has(stream) && this.#take(message, stream)),
      close: () => void this.#open.delete(stream),
    };
  }

  #take(message: ToRun, stream: { after: number | undefined; send: (message: FromRun) => void }) {
    this.received.push(message);
    if (this.isRemoved || message.type === "close") {
      this.isRemoved = true;
      this.isDone = true;
      return stream.send({ type: "removed" });
    }
    if (message.type === "from") {
      stream.after = message.after;
      this.outputs.slice(message.after).forEach((output, index) => stream.send({ type: "output", id: message.after + index + 1, body: output.body, isAnswered: output.result !== undefined }));
      if (this.isDone) stream.send({ type: "done" });
    } else if (message.type === "result") this.outputs[message.id - 1]!.result ??= message.result;
    // One that comes late or was never sent.
    else if ((message.type === "return" || (message.type === "steer" && this.isDone)) && !this.#knows(message.id)) this.say({ type: "steer-returned", submissionId: message.id, ...("undelivered" in message && { undelivered: message.undelivered }) });
  }

  #knows(id: string) {
    return this.received.filter((message) => (message.type === "steer" || message.type === "return") && message.id === id).length > 1
      || this.outputs.some(({ body }) => body.type === "message" && "submissionId" in body.message && body.message.submissionId === id);
  }

  tell(body: RunOutput) {
    this.outputs.push({ body });
    for (const { after, send } of [...this.#open]) if (after !== undefined) send({ type: "output", id: this.outputs.length, body, isAnswered: false });
  }

  say(message: Record<string, unknown> & { type: SteerableMessage["type"] }) {
    this.tell({ type: "message", message: { ...message, ...(message.type !== "disconnected" && { sequence: ++this.#sequence }) } as SteerableMessage });
  }

  finish(message: Record<string, unknown> & { type: SteerableMessage["type"] } = { type: "completed" }) {
    this.say(message);
    this.done();
  }

  done() {
    this.isDone = true;
    for (const { send } of [...this.#open]) send({ type: "done" });
  }

  /** The agent goes on. */
  disconnect() {
    this.isReachable = false;
    for (const { drop } of [...this.#open]) drop();
  }

  reconnect() {
    this.isReachable = true;
  }

  /** The messages that the agent would get, each once. */
  get messages() {
    const seen = new Set<string>();
    return this.received.flatMap((message) => (message.type === "steer" && !seen.has(message.id) && seen.add(message.id) ? [message.text] : []));
  }
}
