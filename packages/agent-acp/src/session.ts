import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  BackgroundWork, client, type ClientConnection, IdleStateUpdate, methods, PROTOCOL_VERSION, RequestPermissionSubject, SessionConfigOption, SessionUpdate, StateUpdate,
  type ClientContext, type McpServerAcpDeclaration, type QuotaPool, type RequestPermissionRequest,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { Decision, RunFailure } from "@octave/contracts";
import { verifyRepository, type AgentTool } from "@octave/core";
import type { Adapter } from "./adapter.ts";
import { SessionError, type Selection, type SessionEnd, type SessionEvent } from "./events.ts";
import { promptBlocks, systemPrompt, type SessionRole } from "./instructions.ts";
import { isPlanUsedUp, offering, researchTools, type Provider } from "./providers.ts";
import { announcesSteering, Steering } from "./steering.ts";
import { ToolServer } from "./tool-server.ts";
import { Turn } from "./turn.ts";
import { shortenPaths, Updates } from "./updates.ts";
import { readUsage, TokenEstimate } from "./usage.ts";

export function workspaceEdit(input: unknown, cwd: string) {
  if (!input || typeof input !== "object" || !("file_path" in input) || typeof input.file_path !== "string") return false;
  const path = input.file_path;
  if (!path.startsWith(cwd + sep)) return false;
  let current = cwd;
  try {
    for (const part of path.slice(cwd.length + 1).split(sep)) {
      if (!part || part === "." || part === "..") return false;
      current += sep + part;
      const info = lstatSync(current, { throwIfNoEntry: false });
      if (info && !info.isDirectory() && !(current === path && info.isFile() && info.nlink === 1)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function validRepository(root: string) {
  try {
    if (realpathSync.native(root) !== root) return false;
    await verifyRepository(root);
    return true;
  } catch {
    return false;
  }
}

async function sharedRead(name: string | null | undefined, input: unknown, roots: string[] = []) {
  if (!input || typeof input !== "object") return false;
  const search = name === "Glob" || name === "Grep";
  const target = search && "path" in input ? input.path : name === "Read" && "file_path" in input ? input.file_path : undefined;
  if (typeof target !== "string" || !isAbsolute(target)) return false;
  // A directory grant only covers searches relative to that directory.
  const glob = name === "Glob" && "pattern" in input ? input.pattern : name === "Grep" && "glob" in input ? input.glob : undefined;
  if (glob !== undefined && (typeof glob !== "string" || isAbsolute(glob) || glob.includes("..") || glob.startsWith("~"))) return false;
  try {
    const file = realpathSync.native(target);
    const info = statSync(file);
    if (!info.isFile() && !(search && info.isDirectory())) return false;
    for (const root of roots) {
      const path = relative(root, file);
      if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) continue;
      if (await validRepository(root) && realpathSync.native(target) === file) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface Limits {
  /** From the start of the program until the message can be sent. */
  start: number;
  /** Without any sign of life. Waiting for a person does not count. */
  progress: number;
  /** Until the backend says who is signed in. */
  identity: number;
  /** After a request to stop. */
  cancel: number;
  /** After the end of a turn, until each message that was sent during it has a verdict. */
  settle: number;
  /** Estimated while the agent works, so the real number can be a little higher. */
  tokens?: number;
}

export const defaultLimits: Limits = { start: 60_000, progress: 10 * 60_000, identity: 10_000, cancel: 4000, settle: 10_000 };

export type QuotaReport = { type: "answer" | "update"; pools: QuotaPool[] } | { type: "failed" };

export interface SessionOptions {
  role?: SessionRole;
  researchRoots?: string[];
  homeRootCount?: number;
  provider: Provider;
  adapter: Adapter;
  cwd: string;
  prompt: string;
  /** The adapter sends a message with a known key only once. */
  submissionId: string;
  selection: Selection;
  providerSessionId?: string;
  approvedCommands?: Set<string>;
  /** Resolves when the last program that used this session is gone. Codex refuses to open a session twice. */
  released?: Promise<void>;
  handoff?: string;
  /** Left out when the adapter cannot carry it. A reply matters more than the tool. */
  tool?: AgentTool;
  limits?: Partial<Limits>;
  onEvent: (event: SessionEvent) => void;
  /** Each quota answer and update. No event, because it is about the account and not the run. May not throw, because the usage limit is checked after it. */
  onQuota?: (report: QuotaReport) => void;
}

export interface SessionStats {
  startMs: number | null;
  firstTextMs: number | null;
  received: number;
  duplicates: number;
  ignored: number;
  blockedPermissions: number;
  instructionProfile?: string;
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
  /** Missing only after the end of a turn, while a message that was sent during it has no verdict. */
  #turn: Turn | undefined = new Turn();
  readonly #steering: Steering;
  readonly #updates: Updates;
  #tokens = new TokenEstimate();
  readonly #open = new Map<string, (decision: Decision | undefined) => void>();
  readonly #end = Promise.withResolvers<SessionEnd>();
  readonly #startedAt = performance.now();
  readonly ended = this.#end.promise;
  readonly stats: SessionStats = { startMs: null, firstTextMs: null, received: 0, duplicates: 0, ignored: 0, blockedPermissions: 0 };
  #isOver = false;
  #isCancelled = false;
  #isPrompted = false;
  /** The agent has read the first message. */
  #isInserted = false;
  #isWorking = false;
  /** How often the cost changed in this turn. Claude Code reports it once for each answer. */
  #answers = 0;
  #lastEnd: SessionEnd | undefined;
  #stopReason: RunFailure | undefined;
  #agent: ClientContext | undefined;
  #connection: ClientConnection | undefined;
  #sessionId: string | undefined;
  readonly #children = new Set<string>();
  #selection: Selection | undefined;
  #costUsd: number | null = null;
  #nextKey = 0;
  #progressTimer: NodeJS.Timeout | undefined;
  #cancelTimer: NodeJS.Timeout | undefined;
  #settleTimer: NodeJS.Timeout | undefined;

  constructor(options: SessionOptions) {
    this.#options = options;
    if (options.role) {
      const reminder = options.provider.backendId === "codex" && options.providerSessionId !== undefined;
      this.stats.instructionProfile = `${options.role}-v1-acp${reminder ? "-reminder" : ""}`;
    }
    this.#limits = { ...defaultLimits, ...options.limits };
    this.#updates = new Updates((event) => {
      if (event.type === "text") this.stats.firstTextMs ??= this.#elapsed();
      this.#emit(event);
    }, options.cwd);
    // Its verdicts also reach a session that is over, because the text belongs to a person.
    this.#steering = new Steering(options.provider.steering, (submissionId, verdict, isRepeated) => {
      const startsRun = verdict === "read" && !isRepeated && this.#startTurnIfOver();
      options.onEvent(verdict === "read" ? { type: "steer-read", submissionId, startsRun } : { type: `steer-${verdict}`, submissionId });
      if (startsRun) this.#emitSelection();
      this.#deliver();
      this.#closeIfSettled();
    });
    void this.#run();
  }

  /**
   * Gives a message to the agent while it works. It never starts a turn on purpose, and is never sent twice.
   * What became of it arrives as a `SteerUpdate`, which can be before this returns.
   */
  steer(submissionId: string, text: string) {
    // This is the message that the session began with.
    if (submissionId === this.#options.submissionId) return;
    this.#steering.add(submissionId, text);
    if (this.#isOver || !this.#turn || this.#stopping()) this.#steering.returnHeld();
    else this.#deliver();
  }

  /** Messages that wait for a verdict. The session has to stay open for them, also after the end of the turn. */
  get pendingSteers() {
    return this.#steering.pending;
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
    let isAskingQuota = false;
    const startTimer = setTimeout(() => {
      if (isAskingQuota) this.#options.onQuota?.({ type: "failed" });
      this.#fail("start-timeout");
    }, this.#limits.start);
    try {
      const { app, initialize, requireSubscription } = connectClient();
      const tools = this.#options.tool && new ToolServer(this.#options.tool);
      if (tools) app.onRequest(methods.client.mcp.message, tools.handleRequest);
      connection = app
        .onNotification(methods.client.session.update, ({ params }) => this.#receive(params.sessionId, params.update))
        .onNotification(methods.client.quota.statusUpdate, ({ params }) => this.#receiveQuota("update", params.pools))
        .onRequest(methods.client.session.requestPermission, ({ params, signal }) => this.#ask(params, signal))
        .connect(adapter.stream);
      const { agent } = connection;
      this.#agent = agent;
      this.#connection = connection;
      const { _meta: meta, capabilities } = await initialize(agent);
      this.#steering.isAnnounced = announcesSteering(meta);
      const server = capabilities?.session?.mcp?.acp ? tools?.register(agent, () => this.#sessionId) : undefined;
      const [sessionId] = await Promise.all([this.#openSession(agent, server), requireSubscription(agent, this.#limits.identity)]);
      isAskingQuota = true;
      const quota = await agent.request(methods.agent.quota.status, {}).catch(() => undefined);
      isAskingQuota = false;
      if (quota) this.#receiveQuota("answer", quota.pools);
      // A session that is over broke the question off itself. That says nothing about the agent.
      else if (!this.#isOver) this.#options.onQuota?.({ type: "failed" });
      if (this.#isOver) return;
      if (this.#isCancelled) return this.#finish({ type: "cancelled" });

      this.stats.startMs = this.#elapsed();
      clearTimeout(startTimer);
      this.#isPrompted = true;
      this.#sawProgress();
      const { prompt, handoff, submissionId, providerSessionId } = this.#options;
      const text = handoff !== undefined && providerSessionId === undefined ? `${handoff}\n\n${prompt}` : prompt;
      const resumedCodex = providerSessionId !== undefined && this.#options.provider.backendId === "codex";
      await agent.request(methods.agent.session.prompt, { sessionId, prompt: promptBlocks(text, resumedCodex ? this.#options.role : undefined), idempotencyKey: submissionId });
      this.#isInserted = true;
      this.#follow();
      this.#deliver();
      await this.ended;
    } catch (error) {
      if (error instanceof SessionError) this.#fail(error.reason);
      else {
        // A stop also refuses a first message that the agent did not read yet.
        if (this.#stopping()) return this.#finish(this.#stopped());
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

  async #openSession(agent: ClientContext, server: McpServerAcpDeclaration | undefined) {
    const { cwd, selection, providerSessionId, released, tool } = this.#options;
    const provider = server && tool ? offering(this.#options.provider, tool.name) : this.#options.provider;
    await released;
    // Do not pass stale paths to either the adapter or the model, including on resume.
    const { researchRoots, homeRootCount } = this.#options;
    if (researchRoots) {
      const valid = await Promise.all(researchRoots.map(validRepository));
      const roots = researchRoots.filter((_, index) => valid[index]);
      this.#options.researchRoots = roots;
      const count = valid.slice(0, homeRootCount).filter(Boolean).length;
      const directories = this.#options.role === "brainstorm" && homeRootCount !== undefined
        ? { mainProject: roots.slice(0, count), linkedProjects: roots.slice(count) }
        : roots;
      if (researchRoots.length || providerSessionId) {
        this.#options.prompt = `Read-only project directories for this turn (ignore earlier directory lists). Use absolute paths when reading files: ${JSON.stringify(directories)}\n\n${this.#options.prompt}`;
      }
    }
    const chosen = { [provider.options.mode]: provider.mode, ...(selection.modelId !== null && { [provider.options.model]: selection.modelId }), ...(selection.thinkingId !== null && { [provider.options.thinking]: selection.thinkingId }) };
    const { role } = this.#options;
    const settings = {
      cwd,
      ...(role !== "brainstorm" && this.#options.researchRoots?.length && { additionalDirectories: this.#options.researchRoots }),
      ...(role && { systemPrompt: systemPrompt(role) }),
      configOptions: Object.entries(chosen).map(([configId, value]) => ({ configId, type: "id" as const, value })),
      ...(provider.sessionMeta && { _meta: provider.sessionMeta }),
      ...(server && { mcpServers: [server] }),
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
    if (providerSessionId === undefined && !(role === "draft" && provider.backendId === "codex")) await agent.request(methods.agent.session.setTitle, { sessionId, title: sessionTitle });
    this.#reportSelection(options ?? []);
    return sessionId;
  }

  #reportSelection(options: SessionConfigOption[]) {
    const { options: names } = this.#options.provider;
    const read = (id: string) => currentValue(options.find(({ configId }) => configId === id));
    const selection = { modelId: read(names.model), thinkingId: read(names.thinking) };
    if (this.#sessionId === undefined || (selection.modelId === this.#selection?.modelId && selection.thinkingId === this.#selection?.thinkingId)) return;
    this.#selection = selection;
    // Between two turns it waits for the next one, which always begins with it.
    if (this.#turn) this.#emitSelection();
  }

  #emitSelection() {
    if (this.#sessionId !== undefined && this.#selection) this.#emit({ type: "session", providerSessionId: this.#sessionId, selection: this.#selection });
  }

  #receive(sessionId: string, update: SessionUpdate) {
    if (this.#isOver) return;
    this.#updates.counts.received += 1;
    this.#sawProgress();
    // Record announced descendants for manual approvals, keeping their output out of the parent reply.
    const root = this.#sessionId ?? this.#options.providerSessionId;
    if (sessionId === root || this.#children.has(sessionId)) {
      if (SessionUpdate.isSubagentUpdate(update)) this.#children.add(update.sessionId);
      if (SessionUpdate.isStateUpdate(update) && StateUpdate.isIdle(update)) {
        for (const work of update.background ?? []) {
          if (BackgroundWork.isSubagent(work)) this.#children.add(work.sessionId);
        }
      }
    }
    if (sessionId !== this.#sessionId) {
      this.#updates.counts.ignored += 1;
      return;
    }
    if (SessionUpdate.isStateUpdate(update)) {
      this.#isWorking = !StateUpdate.isIdle(update);
      this.#turn?.update(update);
      this.#deliver();
    } else if (SessionUpdate.isUserMessage(update) || SessionUpdate.isUserMessageChunk(update)) {
      this.#updates.counts.ignored += 1;
      this.#steering.repeated(update);
    }
    else if (SessionUpdate.isConfigOptionUpdate(update)) this.#reportSelection(update.configOptions);
    // Between two turns there is no reply that this could belong to.
    else if (!this.#turn) this.#updates.counts.ignored += 1;
    else if (SessionUpdate.isUsageUpdate(update)) {
      if (update.cost?.currency === "USD") {
        // It is a running total, so the same amount again is a repeated update.
        if (update.cost.amount !== this.#costUsd) this.#answers += 1;
        this.#costUsd = update.cost.amount;
      }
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
    const turn = this.#turn;
    const parent = request.sessionId === this.#sessionId;
    if (this.#isOver || !turn || this.#stopping() || withdrawn.aborted || (!parent && !this.#children.has(request.sessionId))) {
      return { outcome: { outcome: "cancelled" as const } };
    }

    const { approvedCommands, provider, cwd } = this.#options;
    // A read-only Codex command can ask to run outside its sandbox. Never offer
    // that decision, even for a resumed session, child or remembered command.
    const brainstorm = this.#options.role === "brainstorm";
    if (brainstorm || this.#options.role === "discussion" || this.#options.role === "draft") {
      const { subject } = request;
      const tool = provider.backendId === "claude-code" && subject && RequestPermissionSubject.isToolCall(subject) ? subject.toolCall : undefined;
      if (brainstorm && parent && allow && (tool?.name === "Write" || tool?.name === "Edit") && workspaceEdit(tool.rawInput, cwd)) {
        return { outcome: { outcome: "selected" as const, optionId: allow.optionId } };
      }
      if (allow && tool && (brainstorm || (this.#options.role === "draft" && tool.name === "Read")) && await sharedRead(tool.name, tool.rawInput, this.#options.researchRoots) && !withdrawn.aborted && !this.#stopping()) {
        return { outcome: { outcome: "selected" as const, optionId: allow.optionId } };
      }
      const reading = (brainstorm || this.#options.role === "discussion") && researchTools.includes(tool?.name ?? "");
      if (!reading) {
        this.stats.blockedPermissions++;
        if (this.#options.role === "draft") this.#emit({ type: "activity", activityId: "blocked", tool: "research", title: "Research blocked", status: "failed" });
        return { outcome: deny ? { outcome: "selected" as const, optionId: deny.optionId } : { outcome: "cancelled" as const } };
      }
    }
    const command = parent && allow && approvedCommands ? repeatableCommand(request, provider.backendId, cwd) : undefined;
    // Even an immediate answer can restart an idle agent. Keep the turn open in both cases.
    turn.requestOpened();
    const decision = command && approvedCommands?.has(command.key)
      ? "allow"
      : await this.#promptPermission(request, withdrawn, command);
    turn.requestClosed();
    this.#sawProgress();
    // The adapter has to get the decision first. It handles one message after the other.
    setTimeout(() => this.#deliver(), 0);
    // Never select an adapter's persistent rule, even when remembering a command locally.
    const remember = decision === "allow-session" && !withdrawn.aborted && !this.#stopping() && !this.#isOver && command;
    if (remember) approvedCommands?.add(remember.key);
    const option = decision === "allow" || remember ? allow : decision === "deny" ? deny : undefined;
    return { outcome: option ? { outcome: "selected" as const, optionId: option.optionId } : { outcome: "cancelled" as const } };
  }

  #promptPermission(request: RequestPermissionRequest, withdrawn: AbortSignal, command: ReturnType<typeof repeatableCommand>) {
    const key = String(++this.#nextKey);
    return new Promise<Decision | undefined>((resolve) => {
      this.#open.set(key, resolve);
      withdrawn.addEventListener("abort", () => this.#expire(key), { once: true });
      clearTimeout(this.#progressTimer);
      const description = this.#describe(request);
      if (command) {
        description.title = command.text;
        description.detail = [description.detail, command.directory].filter(Boolean).join("\n");
      }
      this.#emit({ type: "permission", key, ...description, ...(command && { canAllowSession: true }) });
    });
  }

  #receiveQuota(type: "answer" | "update", pools: QuotaPool[]) {
    // Told first, so whoever hears that the plan is used up can already read why.
    this.#options.onQuota?.({ type, pools });
    if (isPlanUsedUp(this.#options.provider, pools, this.#selection?.modelId ?? null)) this.#abort("usage-limit");
  }

  #checkTokens() {
    if (this.#limits.tokens !== undefined && this.#tokens.total > this.#limits.tokens) this.#abort("token-limit");
  }

  #sawProgress() {
    clearTimeout(this.#progressTimer);
    if (this.#isOver || !this.#turn || !this.#isPrompted || this.#open.size > 0) return;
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
    this.#steering.returnHeld();
    // Before the message is sent there is no work to stop, and #run sees the flag.
    if (this.#isPrompted) void this.#agent?.notify(methods.agent.session.cancel, { sessionId: this.#sessionId! }).catch(() => {});
    this.#cancelTimer = setTimeout(() => this.#finish(this.#stopped()), this.#limits.cancel);
  }

  #stopped(): SessionEnd {
    return this.#stopReason ? { type: "failed", reason: this.#stopReason } : { type: "cancelled" };
  }

  /** Sends waiting messages, as soon as they can join the turn that runs. */
  #deliver() {
    if (this.#isOver || !this.#turn || !this.#isInserted || !this.#isWorking || this.#stopping()) return;
    // A loss also takes back the permission that a message waited for. That may not send it into nowhere.
    if (this.#connection?.signal.aborted) return;
    if (this.#options.provider.holdsSteeringForPermission && this.#open.size > 0) return;
    this.#steering.send(this.#agent!, this.#sessionId!);
  }

  /** The agent read a message. When it was finished before, this message has started a turn. Returns whether it did. */
  #startTurnIfOver() {
    // The next turn can begin before the end of this one was looked at. While a subagent or a question is
    // still open, the run is not over, and the message joins it.
    const { finished } = this.#turn ?? {};
    if (finished) this.#complete(finished);
    if (this.#isOver || this.#turn) return false;
    const isUsedUp = this.#isUsedUp();
    clearTimeout(this.#settleTimer);
    this.#lastEnd = undefined;
    this.#turn = new Turn();
    if (this.#isWorking) this.#turn.update({ state: "running" });
    this.#answers = 0;
    this.#tokens = new TokenEstimate();
    this.#updates.startReply();
    this.#follow();
    this.#sawProgress();
    if (isUsedUp) this.#abort("usage-limit");
    return true;
  }

  #follow() {
    const turn = this.#turn;
    void turn?.ended.then((end) => {
      if (turn !== this.#turn || this.#isOver) return;
      this.#complete(end);
      // Paid credits can take over when a plan is used up, so nothing may start the next turn.
      if (this.#isUsedUp() && this.#steering.pending.length > 0) this.#abort("usage-limit");
      this.#closeIfSettled();
    });
  }

  #isUsedUp() {
    return this.#lastEnd?.type === "failed" && this.#lastEnd.reason === "usage-limit";
  }

  #complete(end: IdleStateUpdate) {
    const usage = readUsage(end, this.#costUsd, this.#answers);
    if (Object.values(usage).some((value) => value !== null)) this.#emit({ type: "usage", usage });
    this.#endTurn(this.#outcome(end));
  }

  #outcome(end: IdleStateUpdate): SessionEnd {
    if (IdleStateUpdate.isError(end)) {
      const code = end.error?.code;
      return { type: "failed", reason: code === codes.quota ? "usage-limit" : code === codes.signIn ? "signed-out" : "backend-error" };
    }
    if (this.#stopReason) return { type: "failed", reason: this.#stopReason };
    if (IdleStateUpdate.isCancelled(end)) return { type: "cancelled" };
    return IdleStateUpdate.isEndTurn(end) || !end.stopReason ? { type: "completed" } : { type: "failed", reason: "stopped-early" };
  }

  #endTurn(end: SessionEnd) {
    const turn = this.#turn;
    if (!turn) return;
    this.#expireRequests();
    turn.dispose();
    clearTimeout(this.#progressTimer);
    this.#turn = undefined;
    this.#steering.turnEnded();
    this.#emit({ type: "ended", end });
    this.#lastEnd = end;
    // One of the messages can still start a turn, and closing now would lose it.
    if (!this.#isOver) this.#settleTimer = setTimeout(() => this.#finish(end), this.#limits.settle);
  }

  #closeIfSettled() {
    if (!this.#turn && this.#lastEnd && this.#steering.pending.length === 0) this.#finish(this.#lastEnd);
  }

  #fail(reason: RunFailure) {
    this.#finish({ type: "failed", reason });
  }

  #finish(how: SessionEnd) {
    if (this.#isOver) return;
    const end: SessionEnd = !this.#isPrompted && (how.type === "failed" || how.type === "cancelled") ? { ...how, isUnsent: true } : how;
    this.#expireRequests();
    this.#isOver = true;
    for (const timer of [this.#progressTimer, this.#cancelTimer, this.#settleTimer]) clearTimeout(timer);
    this.#steering.lost();
    if (this.#turn) {
      this.#turn.dispose();
      this.#turn = undefined;
      this.#options.onEvent({ type: "ended", end });
    }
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

// Display titles can omit arguments. Only the structured input can authorize a retry.
function repeatableCommand({ subject, sessionId, title }: RequestPermissionRequest, backend: string, cwd: string) {
  if (!subject) return;
  let text: unknown;
  let directory: unknown;
  if (RequestPermissionSubject.isCommand(subject)) {
    text = subject.command;
    directory = subject.cwd;
  } else if (RequestPermissionSubject.isToolCall(subject)) {
    const { kind, name, rawInput } = subject.toolCall;
    if (kind !== "execute" || !rawInput || typeof rawInput !== "object" || !("command" in rawInput)) return;
    const codex = backend === "codex";
    if (codex ? title !== "Run command?" : name !== "Bash") return;
    const fields = codex ? ["command", "cwd"] : ["command", "description"];
    if (Object.keys(rawInput).some((key) => !fields.includes(key))) return;
    text = rawInput.command;
    directory = "cwd" in rawInput ? rawInput.cwd : codex ? undefined : cwd;
  }
  if (typeof text !== "string" || typeof directory !== "string" || !isAbsolute(directory) || directory.includes("\0")) return;
  // Recognize simple development invocations only. Keep the wrapper and every argument in the key.
  const invocation = /^\/(?:usr\/)?bin\/(?:ba|z)?sh -l?c (['"])([^'"]+)\1$/.exec(text)?.[2] ?? text;
  if (!/^[\w./:@=+ -]+$/.test(invocation)) return;
  if (!/^(?:pnpm|npm|yarn) (?:run )?(?:test(?::[\w-]+)?|build|lint|typecheck|install)(?: |$)/.test(invocation)
    && !/^(?:\/[\w./-]+\/)?node tools\/e2e\.ts(?: |$)/.test(invocation)) return;
  // Resolve again on every retry. A symlink can change even when the command and cwd are identical.
  try {
    const root = realpathSync.native(cwd);
    const target = realpathSync.native(directory);
    const path = relative(root, target);
    if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path) || !statSync(target).isDirectory()) return;
    return { text, directory, key: JSON.stringify([sessionId, subject.type, text, directory, root, target]) };
  } catch {
    // When the directory cannot be verified, only offer a one-time decision.
    return;
  }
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
