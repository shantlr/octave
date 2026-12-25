import { setTimeout as wait } from "node:timers/promises";
import {
  client, type ClientConnection, IdleStateUpdate, methods, PROTOCOL_VERSION, RequestPermissionSubject, SessionConfigOption, SessionUpdate,
  type ClientContext, type QuotaPool, type RequestPermissionRequest,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { Decision, RunFailure } from "@octave/contracts";
import type { Adapter } from "./adapter.ts";
import { SessionError, type Selection, type SessionEnd, type SessionEvent } from "./events.ts";
import { isPlanUsedUp, type Provider } from "./providers.ts";
import { Turn } from "./turn.ts";
import { shortenPaths, Updates } from "./updates.ts";
import { readUsage, TokenEstimate } from "./usage.ts";

export interface Limits {
  /** From the start of the program until the message can be sent. */
  start: number;
  /** Without any sign of life. Waiting for a person does not count. */
  progress: number;
  /** Until the backend says who is signed in. */
  identity: number;
  /** After a request to stop. */
  cancel: number;
  /** Estimated while the agent works, so the real number can be a little higher. */
  tokens?: number;
}

export const defaultLimits: Limits = { start: 60_000, progress: 10 * 60_000, identity: 10_000, cancel: 4000 };

export interface SessionOptions {
  provider: Provider;
  adapter: Adapter;
  cwd: string;
  prompt: string;
  /** The adapter sends a message with a known key only once. */
  submissionId: string;
  selection: Selection;
  providerSessionId?: string;
  /** Resolves when the last program that used this session is gone. Codex refuses to open a session twice. */
  released?: Promise<void>;
  handoff?: string;
  limits?: Partial<Limits>;
  onEvent: (event: SessionEvent) => void;
}

export interface SessionStats {
  startMs: number | null;
  firstTextMs: number | null;
  received: number;
  duplicates: number;
  ignored: number;
}

const clientInfo = { name: "octave", version: "0.0.0" };
/** Both adapters name a new session with one more model call, unless it already has a title. */
const sessionTitle = "Octave discussion";
const codes = { signIn: -32000, quota: -32003, invalidParams: -32602 };

type Identity = { kind?: unknown } | undefined;

export function connectClient(capabilities: { _meta?: Record<string, unknown> } = {}) {
  let identity: Identity;
  const known = Promise.withResolvers<void>();
  const app = client(clientInfo).onNotification("_auth/status_update", (params) => params as { authStatus?: Identity }, ({ params }) => {
    identity = params.authStatus;
    known.resolve();
  });
  return {
    app,
    initialize: (agent: ClientContext) => agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, info: clientInfo, capabilities }),
    /** Refuses everything that is not clearly a subscription. Asked again right before a message is sent. */
    async requireSubscription(agent: ClientContext, timeout = defaultLimits.identity) {
      // The answer itself does not tell a key from a subscription. Asking makes the adapter look, and the notification does.
      await agent.request(methods.agent.auth.status, {});
      await Promise.race([known.promise, new Promise((resolve) => setTimeout(resolve, timeout).unref())]);
      if (identity?.kind === "none") throw new SessionError("signed-out");
      if (identity?.kind !== "account") throw new SessionError("billing-unclear");
    },
  };
}

/** Milliseconds to read what a program wrote before it ended. */
const drainTime = 1000;

export class Session {
  readonly #options: SessionOptions;
  readonly #limits: Limits;
  readonly #turn = new Turn();
  readonly #updates: Updates;
  readonly #tokens = new TokenEstimate();
  readonly #open = new Map<string, (decision: Decision | undefined) => void>();
  readonly #end = Promise.withResolvers<SessionEnd>();
  readonly #startedAt = performance.now();
  readonly ended = this.#end.promise;
  readonly stats: SessionStats = { startMs: null, firstTextMs: null, received: 0, duplicates: 0, ignored: 0 };
  #isOver = false;
  #isCancelled = false;
  #isPrompted = false;
  #stopReason: RunFailure | undefined;
  #agent: ClientContext | undefined;
  #sessionId: string | undefined;
  #selection: Selection | undefined;
  #costUsd: number | null = null;
  #nextKey = 0;
  #progressTimer: NodeJS.Timeout | undefined;
  #cancelTimer: NodeJS.Timeout | undefined;

  constructor(options: SessionOptions) {
    this.#options = options;
    this.#limits = { ...defaultLimits, ...options.limits };
    this.#updates = new Updates((event) => {
      if (event.type === "text") this.stats.firstTextMs ??= this.#elapsed();
      this.#emit(event);
    }, options.cwd);
    void this.#run();
  }

  /** Does nothing for a request that is no longer open. */
  answer(key: string, decision: Decision) {
    const resolve = this.#open.get(key);
    this.#open.delete(key);
    resolve?.(decision);
  }

  cancel() {
    if (this.#isOver || this.#isCancelled) return;
    this.#isCancelled = true;
    this.#stop();
  }

  /** Ends the session here and waits until its programs are gone. */
  async close() {
    this.#finish({ type: "disconnected" });
    await this.#options.adapter.stop();
  }

  async #run() {
    const { adapter } = this.#options;
    let connection: ClientConnection | undefined;
    const lost = adapter.exited.then(async (how) => {
      // A program can be gone before its last output was read, and that can include the end of the reply.
      // Something it left behind can keep the output open, so this has a limit.
      if (how === "exited" && !this.#isOver) await Promise.race([connection?.closed, wait(drainTime)]);
      await wait(0);
      if (this.#stopping()) this.#finish(this.#stopped());
      else if (this.#isPrompted) this.#finish({ type: "disconnected" });
      else this.#fail(how === "not-started" ? "not-installed" : "start-failed");
    });
    const startTimer = setTimeout(() => this.#fail("start-timeout"), this.#limits.start);
    try {
      const { app, initialize, requireSubscription } = connectClient();
      connection = app
        .onNotification(methods.client.session.update, ({ params }) => this.#receive(params.sessionId, params.update))
        .onNotification(methods.client.quota.statusUpdate, ({ params }) => this.#checkQuota(params.pools))
        .onRequest(methods.client.session.requestPermission, ({ params, signal }) => this.#ask(params, signal))
        .connect(adapter.stream);
      const { agent } = connection;
      this.#agent = agent;
      await initialize(agent);
      const [sessionId] = await Promise.all([this.#openSession(agent), requireSubscription(agent, this.#limits.identity)]);
      const quota = await agent.request(methods.agent.quota.status, {}).catch(() => undefined);
      this.#checkQuota(quota?.pools ?? []);
      if (this.#isOver) return;
      if (this.#isCancelled) return this.#finish({ type: "cancelled" });

      this.stats.startMs = this.#elapsed();
      clearTimeout(startTimer);
      this.#isPrompted = true;
      this.#sawProgress();
      const { prompt, handoff, submissionId, providerSessionId } = this.#options;
      const text = handoff !== undefined && providerSessionId === undefined ? `${handoff}\n\n${prompt}` : prompt;
      await agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: "text", text }], idempotencyKey: submissionId });
      this.#complete(await this.#turn.ended);
    } catch (error) {
      if (error instanceof SessionError) this.#fail(error.reason);
      else {
        // A lost program also breaks the open request. Its exit says so more precisely.
        const isLost = await Promise.race([adapter.exited.then(() => true), wait(200).then(() => false)]);
        if (isLost) await lost;
        const code = (error as { code?: unknown }).code;
        this.#fail(code === codes.signIn ? "signed-out" : code === codes.quota ? "usage-limit" : this.#isPrompted ? "backend-error" : "start-failed");
      }
    } finally {
      clearTimeout(startTimer);
      connection?.close();
    }
  }

  async #openSession(agent: ClientContext) {
    const { provider, cwd, selection, providerSessionId, released } = this.#options;
    await released;
    const chosen = { [provider.options.mode]: provider.mode, ...(selection.modelId !== null && { [provider.options.model]: selection.modelId }), ...(selection.thinkingId !== null && { [provider.options.thinking]: selection.thinkingId }) };
    const settings = {
      cwd,
      configOptions: Object.entries(chosen).map(([configId, value]) => ({ configId, type: "id" as const, value })),
      ...(provider.sessionMeta && { _meta: provider.sessionMeta }),
    };

    let sessionId = providerSessionId;
    let options: SessionConfigOption[] | undefined;
    try {
      if (sessionId === undefined) {
        const created = await agent.request(methods.agent.session.new, settings);
        ({ sessionId, configOptions: options } = created);
      } else {
        ({ configOptions: options } = await agent.request(methods.agent.session.resume, { ...settings, sessionId }));
      }
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === codes.signIn || code === codes.quota) throw error;
      if (providerSessionId !== undefined) throw new SessionError("session-lost", error);
      if (code === codes.invalidParams) throw new SessionError("option-unavailable", error);
      throw error;
    }
    this.#sessionId = sessionId;

    // The adapter may accept a model it does not list, or fall back to another one. Neither may happen unseen.
    for (const [configId, value] of Object.entries(chosen)) {
      const option = options?.find((candidate) => candidate.configId === configId);
      const isListed = option && listValues(option).some((entry) => entry.value === value);
      if (!isListed || currentValue(option) !== value) throw new SessionError("option-unavailable");
    }
    // Without a title, Codex asks a model for one in a second session, which does not have the restrictions of Octave.
    if (providerSessionId === undefined) await agent.request(methods.agent.session.setTitle, { sessionId, title: sessionTitle });
    this.#reportSelection(options ?? []);
    return sessionId;
  }

  #reportSelection(options: SessionConfigOption[]) {
    const { options: names } = this.#options.provider;
    const read = (id: string) => currentValue(options.find(({ configId }) => configId === id));
    const selection = { modelId: read(names.model), thinkingId: read(names.thinking) };
    if (this.#sessionId === undefined || (selection.modelId === this.#selection?.modelId && selection.thinkingId === this.#selection?.thinkingId)) return;
    this.#selection = selection;
    this.#emit({ type: "session", providerSessionId: this.#sessionId, selection });
  }

  #receive(sessionId: string, update: SessionUpdate) {
    if (this.#isOver) return;
    this.#updates.counts.received += 1;
    this.#sawProgress();
    // A subagent has a session of its own. The parent reports that it exists.
    if (sessionId !== this.#sessionId) {
      this.#updates.counts.ignored += 1;
      return;
    }
    if (SessionUpdate.isStateUpdate(update)) this.#turn.update(update);
    else if (SessionUpdate.isConfigOptionUpdate(update)) this.#reportSelection(update.configOptions);
    else if (SessionUpdate.isUsageUpdate(update)) {
      this.#costUsd = update.cost?.currency === "USD" ? update.cost.amount : this.#costUsd;
      this.#tokens.contextFilled(update);
      this.#checkTokens();
    } else {
      if (SessionUpdate.isToolCallUpdate(update) && ["completed", "failed", "cancelled"].includes(update.status ?? "")) this.#tokens.toolFinished();
      this.#updates.apply(update);
    }
  }

  async #ask(request: RequestPermissionRequest, withdrawn: AbortSignal) {
    const allow = request.options.find(({ kind }) => kind === "allow_once");
    const deny = request.options.find(({ kind }) => kind === "reject_once");
    if (this.#isOver || this.#stopping()) return { outcome: { outcome: "cancelled" as const } };

    const key = String(++this.#nextKey);
    this.#turn.requestOpened();
    const decision = await new Promise<Decision | undefined>((resolve) => {
      this.#open.set(key, resolve);
      withdrawn.addEventListener("abort", () => this.#expire(key), { once: true });
      clearTimeout(this.#progressTimer);
      this.#emit({ type: "permission", key, ...this.#describe(request) });
    });
    this.#turn.requestClosed();
    this.#sawProgress();
    // Never a lasting permission: Octave only asked about this one time.
    const option = decision === "allow" ? allow : decision === "deny" ? deny : undefined;
    return { outcome: option ? { outcome: "selected" as const, optionId: option.optionId } : { outcome: "cancelled" as const } };
  }

  #checkQuota(pools: QuotaPool[]) {
    if (isPlanUsedUp(this.#options.provider, pools, this.#selection?.modelId ?? null)) this.#abort("usage-limit");
  }

  #checkTokens() {
    if (this.#limits.tokens !== undefined && this.#tokens.total > this.#limits.tokens) this.#abort("token-limit");
  }

  #sawProgress() {
    clearTimeout(this.#progressTimer);
    if (this.#isOver || !this.#isPrompted || this.#open.size > 0) return;
    this.#progressTimer = setTimeout(() => this.#abort("no-progress"), this.#limits.progress);
  }

  #stopping() {
    return this.#isCancelled || this.#stopReason !== undefined;
  }

  /** Stops the agent for a reason of Octave's own. */
  #abort(reason: RunFailure) {
    if (this.#isOver || this.#stopping()) return;
    this.#stopReason = reason;
    if (this.#isPrompted) this.#stop();
    else this.#fail(reason);
  }

  #stop() {
    this.#expireRequests();
    // Before the message is sent there is no work to stop, and #run sees the flag.
    if (this.#isPrompted) void this.#agent?.notify(methods.agent.session.cancel, { sessionId: this.#sessionId! }).catch(() => {});
    this.#cancelTimer = setTimeout(() => this.#finish(this.#stopped()), this.#limits.cancel);
  }

  #stopped(): SessionEnd {
    return this.#stopReason ? { type: "failed", reason: this.#stopReason } : { type: "cancelled" };
  }

  #complete(end: IdleStateUpdate) {
    if (this.#isOver) return;
    const usage = readUsage(end, this.#costUsd);
    if (Object.values(usage).some((value) => value !== null)) this.#emit({ type: "usage", usage });
    if (IdleStateUpdate.isError(end)) {
      const code = end.error?.code;
      this.#fail(code === codes.quota ? "usage-limit" : code === codes.signIn ? "signed-out" : "backend-error");
    } else if (this.#stopReason) this.#fail(this.#stopReason);
    else if (IdleStateUpdate.isCancelled(end)) this.#finish({ type: "cancelled" });
    else if (IdleStateUpdate.isEndTurn(end) || !end.stopReason) this.#finish({ type: "completed" });
    else this.#fail("stopped-early");
  }

  #fail(reason: RunFailure) {
    this.#finish({ type: "failed", reason });
  }

  #finish(end: SessionEnd) {
    if (this.#isOver) return;
    this.#expireRequests();
    this.#isOver = true;
    for (const timer of [this.#progressTimer, this.#cancelTimer]) clearTimeout(timer);
    this.#turn.dispose();
    Object.assign(this.stats, this.#updates.counts);
    this.#end.resolve(end);
  }

  #expireRequests() {
    for (const key of [...this.#open.keys()]) this.#expire(key);
  }

  #expire(key: string) {
    const resolve = this.#open.get(key);
    if (!resolve) return;
    this.#open.delete(key);
    this.#emit({ type: "permission-expired", key });
    resolve(undefined);
  }

  #describe(request: RequestPermissionRequest) {
    const { title, detail } = describe(request);
    return { title: shortenPaths(title, this.#options.cwd), detail: shortenPaths(detail, this.#options.cwd) };
  }

  #emit(event: SessionEvent) {
    if (!this.#isOver) this.#options.onEvent(event);
  }

  #elapsed() {
    return Math.round(performance.now() - this.#startedAt);
  }
}

export function listValues(option: SessionConfigOption) {
  return SessionConfigOption.isSelect(option) ? option.options.flatMap((entry) => ("groupId" in entry ? entry.options : [entry])) : [];
}

export function currentValue(option: SessionConfigOption | undefined) {
  return option && SessionConfigOption.isSelect(option) ? option.currentValue : null;
}

function describe({ title, description, subject }: RequestPermissionRequest) {
  // Codex gives every command the same title, so the command itself comes first.
  if (subject && RequestPermissionSubject.isCommand(subject)) return { title: subject.command, detail: [title, description].filter(Boolean).join("\n") };
  if (subject && RequestPermissionSubject.isToolCall(subject)) {
    const { name, title: call } = subject.toolCall;
    return { title: call ?? title, detail: [name, title, description].filter((part) => part && part !== call).join("\n") };
  }
  return { title, detail: description ?? "" };
}
