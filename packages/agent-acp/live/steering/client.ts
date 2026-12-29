import { setTimeout as wait } from "node:timers/promises";
import { type ClientContext, ContentBlock, IdleStateUpdate, methods, SessionUpdate, StateUpdate, type RequestPermissionRequest } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { Adapter } from "../../src/adapter.ts";
import { isPlanUsedUp, type Provider } from "../../src/providers.ts";
import { connectClient } from "../../src/account.ts";
import { readUsage, TokenEstimate } from "../../src/usage.ts";

/** What happened, in the order in which the client saw it. */
export type Step =
  | { type: "sent"; key: string; via: "prompt" | "steering" }
  /** The adapter answered the request that carried the message. */
  | { type: "answered"; key: string; messageId?: string; outcome?: string }
  | { type: "refused"; key: string; code: number | undefined; message: string }
  /** The agent repeated the message as part of the conversation. */
  | { type: "recorded"; text: string; messageId: string }
  | { type: "text"; text: string }
  | { type: "tool"; id: string; status: string }
  | { type: "asked"; id: number }
  | { type: "withdrawn"; id: number }
  | { type: "state"; state: string; stopReason?: string; tokens: number | null }
  | { type: "cost"; usd: number }
  | { type: "stop" }
  | { type: "closed" };

export type TimedStep = Step & { at: number };

export interface Delivery {
  key: string;
  /** Asks the adapter to take the message back, if the agent did not read it yet. */
  withdraw: () => void;
  settled: Promise<Extract<TimedStep, { type: "answered" | "refused" }>>;
}

export interface OpenOptions {
  model?: string;
  thinking?: string;
  /** Continues a session of an earlier adapter. */
  sessionId?: string;
}

/** Talks to one adapter without the session of Octave, so it can do what that session does not allow yet. */
export class SteeringClient {
  readonly steps: TimedStep[] = [];
  readonly startedAt = performance.now();
  readonly #adapter: Adapter;
  readonly #provider: Provider;
  readonly #cwd: string;
  readonly #onStep: (step: TimedStep) => void;
  readonly #answers = new Map<number, (optionKind: "allow_once" | "reject_once") => void>();
  #waiters: (() => void)[] = [];
  #agent!: ClientContext;
  #close: () => void = () => {};
  #requireSubscription!: () => Promise<void>;
  #lastAsked = 0;
  #model: string | null = null;
  readonly #tokens = new TokenEstimate();
  sessionId = "";
  isPlanUsedUp = false;
  /** From the answer to `initialize`. */
  supportsSteering = false;

  constructor(adapter: Adapter, provider: Provider, cwd: string, onStep: (step: TimedStep) => void = () => {}) {
    this.#adapter = adapter;
    this.#provider = provider;
    this.#cwd = cwd;
    this.#onStep = onStep;
  }

  /** An estimate while the agent works, as in a session of Octave. */
  get estimatedTokens() {
    return this.#tokens.total;
  }

  async open({ model, thinking, sessionId: known }: OpenOptions = {}) {
    this.#model = model ?? null;
    const { app, initialize, requireSubscription } = connectClient();
    const connection = app
      .onNotification(methods.client.session.update, ({ params }) => {
        if (params.sessionId === this.sessionId) this.#receive(params.update);
      })
      .onRequest(methods.client.session.requestPermission, ({ params, signal }) => this.#ask(params, signal))
      .onNotification(methods.client.quota.statusUpdate, ({ params }) => {
        this.isPlanUsedUp ||= isPlanUsedUp(this.#provider, params.pools, this.#model);
      })
      .connect(this.#adapter.stream);
    this.#close = () => connection.close();
    void connection.closed.then(() => this.#add({ type: "closed" }));
    this.#agent = connection.agent;
    this.#requireSubscription = () => requireSubscription(connection.agent);

    const { _meta: meta } = await initialize(connection.agent);
    this.supportsSteering = (meta?.["steering"] as { supported?: unknown } | undefined)?.supported === true;
    const { options, mode, sessionMeta } = this.#provider;
    const chosen = { [options.mode]: mode, ...(model !== undefined && { [options.model]: model }), ...(thinking !== undefined && { [options.thinking]: thinking }) };
    const settings = {
      cwd: this.#cwd,
      configOptions: Object.entries(chosen).map(([configId, value]) => ({ configId, type: "id" as const, value })),
      ...(sessionMeta && { _meta: sessionMeta }),
    };
    if (known !== undefined) {
      this.sessionId = known;
      await connection.agent.request(methods.agent.session.resume, { ...settings, sessionId: known });
      return;
    }
    const { sessionId } = await connection.agent.request(methods.agent.session.new, settings);
    this.sessionId = sessionId;
    // Without a title, the adapter would ask a model for one.
    await connection.agent.request(methods.agent.session.setTitle, { sessionId, title: "Octave steering test" });
  }

  /** The same checks as before a message in Octave: a subscription, with something left of the plan. */
  async requireSubscription() {
    await this.#requireSubscription();
    const { pools } = await this.#agent.request(methods.agent.quota.status, {});
    this.isPlanUsedUp ||= isPlanUsedUp(this.#provider, pools, this.#model);
    if (this.isPlanUsedUp) throw new Error("The plan is used up");
  }

  /** `idempotencyKey` is the key itself, unless a test wants none. */
  prompt(key: string, text = key, { isKeyed = true } = {}): Delivery {
    return this.#deliver(key, "prompt", (cancellationSignal) =>
      this.#agent.request(methods.agent.session.prompt, { sessionId: this.sessionId, prompt: [{ type: "text", text }], ...(isKeyed && { idempotencyKey: key }) }, { cancellationSignal }),
    );
  }

  /** Codex only. With `hostOwnsIdle`, the adapter may not start a turn for this message. */
  steer(key: string, text = key, { hostOwnsIdle = true } = {}): Delivery {
    return this.#deliver(key, "steering", (cancellationSignal) =>
      this.#agent.request("_session/steering", { sessionId: this.sessionId, prompt: [{ type: "text", text }], ...(hostOwnsIdle && { _meta: { steering: { idleBehavior: "promptRequired" } } }) }, { cancellationSignal }),
    );
  }

  stop() {
    this.#add({ type: "stop" });
    void this.#agent.notify(methods.agent.session.cancel, { sessionId: this.sessionId }).catch(() => {});
  }

  answer(id: number, kind: "allow_once" | "reject_once") {
    this.#answers.get(id)?.(kind);
    this.#answers.delete(id);
  }

  get openRequests() {
    return [...this.#answers.keys()];
  }

  /** Resolves with the first step that fits, also when it is already there. */
  async until<Found extends TimedStep = TimedStep>(fits: (step: TimedStep) => boolean, timeout = 5000): Promise<Found> {
    const deadline = performance.now() + timeout;
    while (true) {
      const found = this.steps.find(fits);
      if (found) return found as Found;
      const left = deadline - performance.now();
      if (left <= 0) throw new Error(`Nothing fits ${fits} in\n${this.describe()}`);
      await Promise.race([new Promise<void>((resolve) => this.#waiters.push(resolve)), wait(left)]);
    }
  }

  describe() {
    return this.steps.map(({ at, ...step }) => `${String(at).padStart(6)} ${JSON.stringify(step)}`).join("\n");
  }

  async close() {
    this.#close();
    await this.#adapter.stop();
  }

  #deliver(key: string, via: "prompt" | "steering", send: (signal: AbortSignal) => Promise<unknown>): Delivery {
    const controller = new AbortController();
    this.#add({ type: "sent", key, via });
    const settled = send(controller.signal).then(
      (result) => {
        const { messageId, outcome } = result as { messageId?: string; outcome?: string };
        return this.#add({ type: "answered", key, ...(messageId !== undefined && { messageId }), ...(outcome !== undefined && { outcome }) });
      },
      (error: { code?: number; message: string }) => this.#add({ type: "refused", key, code: error.code, message: error.message }),
    );
    return { key, withdraw: () => controller.abort(), settled: settled as Delivery["settled"] };
  }

  async #ask({ options }: RequestPermissionRequest, withdrawn: AbortSignal) {
    const id = ++this.#lastAsked;
    const kind = await new Promise<"allow_once" | "reject_once" | undefined>((resolve) => {
      this.#answers.set(id, resolve);
      withdrawn.addEventListener(
        "abort",
        () => {
          this.#answers.delete(id);
          this.#add({ type: "withdrawn", id });
          resolve(undefined);
        },
        { once: true },
      );
      this.#add({ type: "asked", id });
    });
    const option = options.find((candidate) => candidate.kind === kind);
    return { outcome: option ? { outcome: "selected" as const, optionId: option.optionId } : { outcome: "cancelled" as const } };
  }

  #receive(update: SessionUpdate) {
    if (SessionUpdate.isStateUpdate(update)) {
      const idle = StateUpdate.isIdle(update) ? update : undefined;
      this.#add({
        type: "state",
        state: update.state,
        ...(idle?.stopReason && { stopReason: idle.stopReason }),
        tokens: idle ? readUsage(idle as IdleStateUpdate, null).totalTokens : null,
      });
    } else if (SessionUpdate.isUserMessage(update)) this.#recorded(update.messageId, update.content ?? []);
    else if (SessionUpdate.isUserMessageChunk(update)) this.#recorded(update.messageId, [update.content]);
    else if (SessionUpdate.isAgentMessageChunk(update)) {
      if (ContentBlock.isText(update.content)) this.#add({ type: "text", text: update.content.text });
    } else if (SessionUpdate.isToolCallUpdate(update)) {
      if (["completed", "failed", "cancelled"].includes(update.status ?? "")) this.#tokens.toolFinished();
      if (update.status) this.#add({ type: "tool", id: update.toolCallId, status: update.status });
    } else if (SessionUpdate.isUsageUpdate(update)) {
      this.#tokens.contextFilled(update);
      if (update.cost?.currency === "USD") this.#add({ type: "cost", usd: update.cost.amount });
    }
  }

  #recorded(messageId: string, content: ContentBlock[]) {
    this.#add({ type: "recorded", messageId, text: content.map((block) => (ContentBlock.isText(block) ? block.text : "")).join("") });
  }

  #add(step: Step) {
    const timed = { ...step, at: Math.round(performance.now() - this.startedAt) } as TimedStep;
    this.steps.push(timed);
    this.#onStep(timed);
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
    return timed;
  }
}
