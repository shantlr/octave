import type { Frame, Program } from "./listen.ts";
import { requestTools } from "./mcp-request.ts";

interface Request {
  id: number;
  method: string;
  params: Frame;
}

export interface Input {
  text: string;
  clientId: string;
  turnId: string;
}

const model = "gpt-6-luna";
export const threadId = "01a2ae0b-0000-7000-8000-000000000001";

/**
 * Plays the app-server of Codex 0.179.0 below its adapter, one message at a time. The order of messages is that
 * of a real run on 25 December 2026. A test decides when anything happens.
 */
export class FakeCodex {
  modelName = "GPT-6 Luna";
  isSignedIn = true;
  /** Never says who is signed in. */
  isSilent = false;
  /** Works with a key, which costs extra. */
  usesKey = false;
  /** Messages that started a turn, and messages that joined one. */
  readonly starts: Input[] = [];
  readonly steers: Input[] = [];
  readonly interrupts: string[] = [];
  /** Set to answer the next `turn/steer` later, or with an error. */
  onSteer: ((accept: () => void, refuse: (message: string) => void) => void) | undefined;
  /** The thread that it goes on with. */
  resumed: string | undefined;
  /** What the last thread and the last turn were asked to be: folder, sandbox and the rest. */
  thread: Frame = {};
  turn: Frame = {};
  temporary: string | undefined;
  /** What it answers about installed skills. */
  skills: string[] = [];
  /** Asks for the tools that it was given when a thread starts, as the real one does. */
  loadsTools = false;
  /** Its answer about the subscription. */
  rateLimits: Frame = { limitId: "codex", limitName: null, primary: { usedPercent: 1, windowDurationMins: 10_080, resetsAt: null }, secondary: null, credits: null, planType: "plus" };
  #program!: Program;
  #turns = 0;
  #running: string | undefined;
  #total = 0;
  #asked = 0;
  #answers = new Map<unknown, (result: Frame) => void>();
  #waiters: (() => void)[] = [];

  start(program: Program) {
    this.#program = program;
    this.temporary = program.temporary;
  }

  receive(frame: Frame) {
    if (frame["method"] === undefined) this.#answers.get(frame["id"])?.(frame["result"] as Frame);
    else if (frame["id"] !== undefined) this.#answer(frame as unknown as Request);
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  #answer({ id, method, params }: Request) {
    const reply = (result: Frame) => this.#program.send({ id, result });
    const textOf = () => (params["input"] as { text?: string }[]).map(({ text }) => text ?? "").join("");
    const clientId = params?.["clientUserMessageId"] as string;
    switch (method) {
      case "initialize":
        return reply({ userAgent: "octave/0.179.0", codexHome: "/nowhere", platformFamily: "unix", platformOs: "macos" });
      case "account/read":
        if (this.isSilent) return;
        return reply({ account: this.usesKey ? { type: "apiKey" } : this.isSignedIn ? { type: "chatgpt", email: "someone@example.com", planType: "plus" } : null, requiresOpenaiAuth: true });
      case "config/read":
        return reply({ config: { model, model_reasoning_effort: "low" }, origins: {}, layers: [] });
      case "configRequirements/read":
        return reply({ requirements: null });
      case "permissionProfile/list":
        return reply({ data: [":read-only", ":workspace", ":danger-full-access"].map((name) => ({ id: name, description: null, allowed: true })), nextCursor: null });
      case "model/list":
        return reply({ data: [{ id: model, model, displayName: this.modelName, description: "", hidden: false, isDefault: true, inputModalities: ["text"], supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }], defaultReasoningEffort: "low", additionalSpeedTiers: [], serviceTiers: [] }], nextCursor: null });
      case "experimentalFeature/list":
        // Without this one, the adapter hands no tools over.
        return reply({ data: this.loadsTools ? [{ name: "mcp_2026_07_28", stage: "underDevelopment", displayName: null, description: null, announcement: null, enabled: false, defaultEnabled: false }] : [], nextCursor: null });
      case "skills/list":
        return reply({ data: (params["cwds"] as string[]).map((cwd) => ({ cwd, skills: this.skills.map((name) => ({ name, description: `About ${name}`, path: `/skills/${name}/SKILL.md`, scope: "user", enabled: true })), errors: [] })), nextCursor: null });
      case "thread/start":
      case "thread/resume": {
        this.thread = params;
        this.resumed = params["threadId"] as string | undefined;
        const answer = () => reply({
          thread: this.#thread(params["cwd"]),
          model, modelProvider: "openai", serviceTier: null, cwd: params["cwd"], approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: { type: "readOnly", networkAccess: false }, reasoningEffort: "low",
        });
        return this.loadsTools ? void this.#listTools().finally(answer) : answer();
      }
      case "thread/read":
        // A new program has not loaded what an earlier one left.
        return reply({ thread: { ...this.#thread("/"), ...(!this.thread["cwd"] && { status: { type: "notLoaded" } }) } });
      case "account/rateLimits/read":
        return reply({ rateLimits: this.rateLimits, rateLimitsByLimitId: {} });
      case "turn/start": {
        const turnId = `turn-${++this.#turns}`;
        this.turn = params;
        this.#running = turnId;
        this.starts.push({ text: textOf(), clientId, turnId });
        reply({ turn: { id: turnId, items: [], status: "inProgress", error: null } });
        return this.#notify("turn/started", { threadId, turn: { id: turnId, items: [], status: "inProgress", error: null } });
      }
      case "turn/steer": {
        const turnId = params["expectedTurnId"] as string;
        this.steers.push({ text: textOf(), clientId, turnId });
        const refuse = (message: string) => this.#program.send({ id, error: { code: -32600, message } });
        const accept = () => (this.#running === turnId ? reply({ turnId }) : refuse("no active turn to steer"));
        const decide = this.onSteer;
        this.onSteer = undefined;
        return decide ? decide(accept, refuse) : accept();
      }
      case "turn/interrupt":
        this.interrupts.push(params["turnId"] as string);
        return reply({});
      default:
        return reply({ data: [], nextCursor: null });
    }
  }

  #listTools() {
    const servers = ((this.thread["config"] as Frame | undefined)?.["mcp_servers"] ?? {}) as Record<string, { url?: string; http_headers?: Record<string, string> }>;
    return Promise.allSettled(Object.values(servers).flatMap(({ url, http_headers }) => (url ? [requestTools(url, http_headers, "tools/list")] : [])));
  }

  /** Calls a tool that Octave offers, over the connection that it was given when its thread started. */
  callTool(server: string, name: string, input: unknown) {
    const { url, http_headers } = (this.thread["config"] as { mcp_servers: Record<string, { url: string; http_headers?: Record<string, string> }> }).mcp_servers[server]!;
    return requestTools(url, http_headers, "tools/call", { name, arguments: input }, { threadId });
  }

  #thread(cwd: unknown) {
    return { id: threadId, preview: "", ephemeral: this.thread["ephemeral"] === true, historyMode: "legacy", modelProvider: "openai", model, createdAt: 1, updatedAt: 1, status: { type: "idle" }, path: this.thread["ephemeral"] === true ? null : `/nowhere/sessions/${threadId}.jsonl`, cwd, cliVersion: "0.179.0", source: "appServer", name: null, turns: [] };
  }

  async started(count: number) {
    await this.#until(() => this.starts.length >= count, `${count} turns`);
    return this.starts[count - 1]!;
  }

  async steered(count: number) {
    await this.#until(() => this.steers.length >= count, `${count} steers`);
    return this.steers[count - 1]!;
  }

  async interrupted() {
    await this.#until(() => this.interrupts.length > 0, "an interrupt");
  }

  async #until(isDone: () => boolean, what: string) {
    const deadline = performance.now() + 4000;
    while (!isDone()) {
      if (performance.now() > deadline) throw new Error(`Codex never got ${what}`);
      await Promise.race([new Promise<void>((resolve) => this.#waiters.push(resolve)), new Promise((resolve) => setTimeout(resolve, 100))]);
    }
  }

  #notify(method: string, params: Frame) {
    this.#program.send({ method, params });
  }

  /** The agent writes a message into its conversation. This is what a model call reads. */
  records({ text, clientId, turnId }: Input) {
    const item = { type: "userMessage", id: `item-${clientId}`, clientId, content: [{ type: "text", text, text_elements: [] }] };
    this.#notify("item/started", { threadId, turnId, item, startedAtMs: 1 });
    this.#notify("item/completed", { threadId, turnId, item, completedAtMs: 1 });
  }

  says(turnId: string, text: string) {
    const item = { type: "agentMessage", id: `reply-${text}`, text };
    this.#notify("item/started", { threadId, turnId, item: { ...item, text: "" }, startedAtMs: 1 });
    this.#notify("item/agentMessage/delta", { threadId, turnId, itemId: item.id, delta: text });
    this.#notify("item/completed", { threadId, turnId, item, completedAtMs: 1 });
  }

  /** The whole plan each time, with one state for each step. */
  plans(turnId: string, steps: Record<string, "pending" | "inProgress" | "completed">) {
    this.#notify("turn/plan/updated", { threadId, turnId, explanation: null, plan: Object.entries(steps).map(([step, status]) => ({ step, status })) });
  }

  #command(id: string, status: string, command = "sleep 5") {
    return { type: "commandExecution", id, command, cwd: "/", processId: null, source: "agent", status, commandActions: [], aggregatedOutput: null, exitCode: status === "completed" ? 0 : null, durationMs: null };
  }

  runsCommand(turnId: string, id: string, command?: string) {
    this.#notify("item/started", { threadId, turnId, item: this.#command(id, "inProgress", command), startedAtMs: 1 });
  }

  commandEnds(turnId: string, id: string, command?: string) {
    this.#notify("item/completed", { threadId, turnId, item: this.#command(id, "completed", command), completedAtMs: 1 });
  }

  asks(turnId: string, itemId: string, command = "curl https://example.com") {
    const id = `ask-${++this.#asked}`;
    this.#program.send({ id, method: "item/commandExecution/requestApproval", params: { threadId, turnId, itemId, startedAtMs: 1, reason: "network", command, cwd: this.thread["cwd"], commandActions: [], availableDecisions: ["accept", "cancel"] } });
    return new Promise<Frame>((resolve) => this.#answers.set(id, resolve));
  }

  /** It wants to create a file where its sandbox cannot write. */
  asksToWrite(turnId: string, itemId: string, path: string) {
    const id = `ask-${++this.#asked}`;
    const item = { type: "fileChange", id: itemId, status: "inProgress", changes: [{ path, kind: { type: "add" }, diff: "sample\n" }] };
    this.#notify("item/started", { threadId, turnId, item, startedAtMs: 1 });
    this.#program.send({ id, method: "item/fileChange/requestApproval", params: { threadId, turnId, itemId, startedAtMs: 1, reason: null, grantRoot: null } });
    return new Promise<Frame>((resolve) => this.#answers.set(id, resolve));
  }

  /** Codex counts from the start of the thread. */
  uses(turnId: string, tokens: number) {
    this.#total += tokens;
    const count = (value: number) => ({ totalTokens: value, inputTokens: value, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 });
    this.#notify("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { total: count(this.#total), last: count(tokens), modelContextWindow: 272_000 } });
  }

  completes(turnId: string, status: "completed" | "interrupted" = "completed") {
    if (this.#running === turnId) this.#running = undefined;
    this.#notify("turn/completed", { threadId, turn: { id: turnId, items: [], status, error: null } });
  }

  /** It lost its provider and tries again, as on 28 December 2026. It goes on like this for as long as the outage lasts. */
  reconnects(turnId: string) {
    this.#notify("error", { threadId, turnId, willRetry: true, error: { message: "Reconnecting... waiting for network", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: "Connection failed: error sending request" } });
  }

  /** The turn ends with an error of Codex itself. */
  fails(turnId: string, codexErrorInfo: unknown, message = "It did not work") {
    if (this.#running === turnId) this.#running = undefined;
    const error = { message, codexErrorInfo, additionalDetails: null };
    this.#notify("error", { threadId, turnId, willRetry: false, error });
    this.#notify("turn/completed", { threadId, turn: { id: turnId, items: [], status: "failed", error } });
  }

  crash() {
    this.#program.end();
  }
}
