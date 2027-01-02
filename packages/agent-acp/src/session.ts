import { setTimeout as wait } from "node:timers/promises";
import {
  BackgroundWork, type ClientConnection, IdleStateUpdate, methods, SessionConfigOption, SessionUpdate, StateUpdate,
  type AvailableCommand, type ClientContext, type McpServerAcpDeclaration, type QuotaPool, type RequestPermissionRequest,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { AccountProblem, Decision, ModelUsage, RunFailure, SessionInventory, AgentStartError } from "@octave/contracts";
import type { AgentTool } from "@octave/core";
import { accountLimit, connectClient, signInCode, type AccountCheck } from "./account.ts";
import type { Adapter } from "./adapter.ts";
import { SessionError, type Selection, type SessionEnd, type SessionEvent } from "./events.ts";
import { afterOpening, afterRefusal, afterSandbox, promptBlocks, squashTool, systemPrompt, type Refusal, type SessionRole, type StoppedCommand, type SuppliedSkill } from "./instructions.ts";
import { takeInventory } from "./inventory.ts";
import { isPlanUsedUp, offering, webTools, type Provider } from "./providers.ts";
import { SessionPermissions, validRepository } from "./session-permissions.ts";
import { SandboxBlocks, type FindDenials } from "./sandbox-denials.ts";
import { explainStart } from "./start-error.ts";
import { isAgentGone, isConnectionProblem, isSessionGone, retriedConnection, saysAgentIsGone } from "./outage.ts";
import { isDeepStrictEqual } from "node:util";
import { announcesSteering, Steering } from "./steering.ts";
import { ToolServer } from "./tool-server.ts";
import { BackgroundChecks } from "./background-checks.ts";
import { Turn } from "./turn.ts";
import { Updates } from "./updates.ts";
import { readUsage, TokenEstimate } from "./usage.ts";

type StopRequest = Extract<SessionEnd, { type: "failed" | "cancelled" }>;

export interface Limits {
  /** From the start of the program until the message can be sent. */
  start: number;
  /** Without any sign of life. Waiting for a person does not count. */
  progress: number;
  /** While Claude is idle waiting for a background terminal to exit. */
  backgroundProgress: number;
  /** Until the backend says who is signed in. */
  identity: number;
  /** Without a word from the agent, until Octave checks whether the provider can be reached. */
  quiet: number;
  /** Between two checks while it cannot. */
  recheck: number;
  /** After a request to stop. */
  cancel: number;
  /** After the end of a turn, until each message that was sent during it has a verdict. */
  settle: number;
  /** Estimated while the agent works, so the real number can be a little higher. */
  tokens?: number;
}

export const defaultLimits: Limits = { start: 70_000, progress: 10 * 60_000, backgroundProgress: 30 * 60_000, identity: accountLimit, quiet: 20_000, recheck: 15_000, cancel: 4000, settle: 10_000 };

export type QuotaReport = { type: "answer" | "update"; pools: QuotaPool[] } | { type: "failed" };

export interface SessionOptions {
  octie?: boolean;
  allowOctieRequest?: ()=>Promise<boolean>;
  role?: SessionRole;
  /** It works on a runner, where the person is asked about everything beyond its sandbox. `readOnly` is a folder whose edits carry a warning. When it does not start there, it says why, because nobody can look. */
  runner?: { readOnly?: string };
  keepActivityDetails?: boolean;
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
  tools?: AgentTool[];
  /** The skills in the instructions of its role. Without it, nothing is said about what the session has. */
  suppliedSkills?: readonly SuppliedSkill[];
  limits?: Partial<Limits>;
  /** Whether the provider can be reached. Without it, silence has its limit whatever the reason, as for a request in the background. */
  reach?: () => Promise<boolean>;
  /** What the sandbox of this computer recorded. Without it, only the agent can tell that its sandbox stopped a command. */
  findDenials?: FindDenials;
  onEvent: (event: SessionEvent) => void;
  /** When the start of the adapter began, on the clock of `performance`. */
  startedAt?: number;
  /** Hears how the account check went, before its result takes effect. */
  onAccount?: (check: AccountCheck) => void;
  /** The first message has just left for the agent. */
  onSent?: () => void;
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

/** Both adapters name a new session with one more model call, unless it already has a title. */
const sessionTitle = "Octave discussion";
const codes = { signIn: signInCode, quota: -32003, invalidParams: -32602 };

/** An agent that only runs into refusals of Octave or into its sandbox gets no further turns after these. On a runner it can work for days. */
const maxContinuations = { here: 5, onRunner: 20 };

/** A timer that is this late was held up by a computer that slept. */
const sleepMargin = 5000;

/** Milliseconds to read what a program wrote before it ended. */
const drainTime = 1000;

export class Session {
  readonly #options: SessionOptions;
  readonly #limits: Limits;
  /** Missing only after the end of a turn, while a message that was sent during it has no verdict. */
  #turn: Turn | undefined = new Turn();
  readonly #steering: Steering;
  readonly #checks = new BackgroundChecks();
  #reportTimer: NodeJS.Timeout | undefined;
  readonly #updates: Updates;
  #tokens = new TokenEstimate();
  readonly #permissions: SessionPermissions;
  readonly #sandboxBlocks: SandboxBlocks;
  readonly #end = Promise.withResolvers<SessionEnd>();
  readonly #startedAt = performance.now();
  readonly ended = this.#end.promise;
  readonly stats: SessionStats = { startMs: null, firstTextMs: null, received: 0, duplicates: 0, ignored: 0, blockedPermissions: 0 };
  #isOver = false;
  /** A prompt may be sent before the agent acknowledges it or begins work. */
  #prompt: { connection: ClientConnection; sessionId: string; inserted: boolean } | undefined;
  #stopRequest: StopRequest | undefined;
  #isWorking = false;
  /** How often the cost changed in this turn. Claude Code reports it once for each answer. */
  #answers = 0;
  readonly #earlierUsage: ModelUsage[] = [];
  #lastEnd: SessionEnd | undefined;
  /** What was refused in this turn, and by whom. Only where the agent goes on after it. */
  #refusals: Refusal[] = [];
  #continuations = 0;
  #approvalGeneration = 0;
  #startupMode: { value: string; resolve: (applied: boolean) => void } | undefined;
  #sessionId: string | undefined;
  readonly #children = new Set<string>();
  /** Searches and pages of helpers. Only the first update of a call has the name of its tool. */
  readonly #helperWeb = new Set<string>();
  #selection: Selection | undefined;
  #hasLoadedTools = false;
  #commands: readonly AvailableCommand[] | undefined;
  /** The last one that was sent. */
  #inventory: SessionInventory | undefined;
  #costUsd: number | null = null;
  #progressTimer: NodeJS.Timeout | undefined;
  #cancelTimer: NodeJS.Timeout | undefined;
  #settleTimer: NodeJS.Timeout | undefined;
  #isLost = false;
  /** When the agent last sent anything, and when it last said that it has no connection. */
  #lastSign = 0;
  #lastRetry = Number.NEGATIVE_INFINITY;
  #retryTimer: NodeJS.Timeout | undefined;
  #reachTimer: NodeJS.Timeout | undefined;

  async setPermissionMode(value: string) {
    if (this.#prompt) return this.#applyMode(this.#prompt.connection.agent, this.#prompt.sessionId, value);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.#startupMode?.resolve(false);
    this.#startupMode = { value, resolve };
    return Promise.race([promise, this.ended.then(() => false)]);
  }

  async #applyMode(agent: ClientContext, sessionId: string, value: string) {
    if (this.#isOver || this.#stopRequest) return false;
    const configId = this.#options.provider.options.mode;
    const { configOptions } = await agent.request(methods.agent.session.setConfigOption, {
      sessionId, configId, type: "id", value,
    });
    const mode = configOptions.find((option) => option.configId === configId);
    if (currentValue(mode) !== value) return false;
    // A session decision still on screen belongs to the previous mode.
    this.#approvalGeneration++;
    this.#options.approvedCommands?.clear();
    return true;
  }

  constructor(options: SessionOptions) {
    this.#options = options;
    this.#permissions = new SessionPermissions(options, (event) => this.#emit(event));
    this.#sandboxBlocks = new SandboxBlocks(options.role === "draft" ? undefined : options.findDenials);
    if (options.role) {
      const reminder = options.provider.backendId === "codex" && options.providerSessionId !== undefined;
      this.stats.instructionProfile = `${options.role}-v1-acp${reminder ? "-reminder" : ""}`;
    }
    this.#limits = { ...defaultLimits, ...options.limits };
    this.#updates = new Updates((event) => {
      if (event.type === "text") {
        this.stats.firstTextMs ??= this.#elapsed();
        if (event.text.trim()) this.#checks.replied();
      }
      this.#emit(event);
    }, options.cwd, options.provider.backendId, options.keepActivityDetails);
    // Its verdicts also reach a session that is over, because the text belongs to a person.
    this.#steering = new Steering(options.provider.steering, (submissionId, verdict, isRepeated) => {
      const startsRun = verdict === "read" && !isRepeated && this.#startTurnIfOver();
      options.onEvent(verdict === "read" ? { type: "steer-read", submissionId, startsRun } : { type: `steer-${verdict}`, submissionId });
      if (startsRun) {
        this.#emitSelection();
        this.#reportInventory();
      }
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
    if (this.#isOver || !this.#turn || this.#stopRequest) this.#steering.returnHeld();
    else this.#deliver();
  }

  /** Messages that wait for a verdict. The session has to stay open for them, also after the end of the turn. */
  get pendingSteers() {
    return this.#steering.pending;
  }

  /** Does nothing for a request that is no longer open. */
  answer(key: string, decision: Decision) {
    this.#permissions.answer(key, decision);
  }

  cancel() {
    this.#stop({ type: "cancelled" });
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
      if (this.#stopRequest) this.#finish(this.#stopRequest);
      else if (this.#prompt) this.#finish({ type: "disconnected" });
      else await this.#failStart(how === "not-started" ? "not-installed" : "start-failed");
    });
    let isAskingQuota = false;
    const startTimer = setTimeout(() => {
      if (isAskingQuota) this.#options.onQuota?.({ type: "failed" });
      void this.#failStart("start-timeout");
    }, this.#limits.start);
    const { app, initialize, requireSubscription, refusedSignIn } = connectClient({}, {
      ...(this.#options.startedAt !== undefined && { startedAt: this.#options.startedAt }),
      // Closing the connection also breaks the question off. That says nothing about the account.
      onAccount: (check) => this.#isOver || this.#options.onAccount?.(check),
    });
    let opening: Promise<string> | undefined;
    try {
      const tools = this.#options.tools?.length ? new ToolServer(...this.#options.tools) : undefined;
      if (tools) {
        app.onRequest(methods.client.mcp.message, tools.handleRequest);
        tools.onListed = () => {
          this.#hasLoadedTools = true;
          this.#reportInventory();
        };
      }
      connection = app
        .onNotification(methods.client.session.update, ({ params }) => this.#receive(params.sessionId, params.update))
        .onNotification(methods.client.quota.statusUpdate, ({ params }) => this.#receiveQuota("update", params.pools))
        .onRequest(methods.client.session.requestPermission, ({ params, signal }) => this.#ask(params, signal))
        .connect(adapter.stream);
      const { agent } = connection;
      const { _meta: meta, capabilities } = await initialize(agent);
      this.#steering.isAnnounced = announcesSteering(meta);
      const server = capabilities?.session?.mcp?.acp ? tools?.register(agent, () => this.#sessionId) : undefined;
      opening = this.#openSession(agent, server);
      const [sessionId] = await Promise.all([opening, requireSubscription(agent, this.#limits.identity)]);
      isAskingQuota = true;
      const quota = await agent.request(methods.agent.quota.status, {}).catch(() => undefined);
      isAskingQuota = false;
      if (quota) this.#receiveQuota("answer", quota.pools);
      // A session that is over broke the question off itself. That says nothing about the agent.
      else if (!this.#isOver) this.#options.onQuota?.({ type: "failed" });
      if (this.#isOver) return;
      if (this.#stopRequest) return this.#finish(this.#stopRequest);

      // A change during startup must be confirmed before the agent sees the prompt.
      while (this.#startupMode) {
        const { value, resolve } = this.#startupMode;
        this.#startupMode = undefined;
        const applied = await this.#applyMode(agent, sessionId, value).catch(() => false);
        resolve(applied);
        if (this.#isOver) return;
        if (this.#stopRequest) return this.#finish(this.#stopRequest);
        if (!applied) throw new SessionError("option-unavailable");
      }
      this.stats.startMs = this.#elapsed();
      clearTimeout(startTimer);
      this.#prompt = { connection, sessionId, inserted: false };
      this.#sawProgress();
      this.#watchConnection();
      const { prompt, handoff, submissionId, providerSessionId } = this.#options;
      const text = handoff !== undefined && providerSessionId === undefined ? `${handoff}\n\n${prompt}` : prompt;
      // Codex can skip the Lead, Studio and Quick Replies instructions even on the first Brainstorm turn.
      const codex = this.#options.provider.backendId === "codex";
      // Both agents can forget at the end of a turn what only their session told them.
      const offersSquash = this.#options.tools?.some(({ name }) => name === squashTool);
      if (this.#options.octie && !await this.#allowRequest()) return;
      const answer = agent.request(methods.agent.session.prompt, { sessionId, prompt: promptBlocks(text, codex && providerSessionId !== undefined ? this.#options.role : undefined, codex && this.#options.role === "brainstorm", offersSquash), idempotencyKey: submissionId });
      this.#options.onSent?.();
      await answer;
      this.#prompt.inserted = true;
      this.#follow();
      this.#deliver();
      await this.ended;
    } catch (error) {
      // A stop also refuses a first message that the agent did not read yet, and can come during the account check.
      if (this.#stopRequest) return this.#finish(this.#stopRequest);
      // A lost program also breaks the open request. Its exit says so more precisely.
      const isProgramLost = () => Promise.race([adapter.exited.then(() => true), wait(200).then(() => false)]);
      if (error instanceof SessionError) {
        const isRefused = error.accountProblem === "account-request-failed" && this.#options.runner;
        if (isRefused && (await isProgramLost())) return await lost;
        // An agent that does not run cannot say who is signed in either, and says more about it when it is asked for a session.
        const refusal = isRefused ? await Promise.race([opening?.then(() => undefined, (reason: unknown) => reason), wait(drainTime)]) : undefined;
        await this.#failStart(error.reason, (refusal instanceof SessionError ? refusal.cause : refusal) ?? error.cause, error.accountProblem);
      }
      else {
        if (await isProgramLost()) await lost;
        const { code, message } = error as { code?: unknown; message?: unknown };
        if (this.#prompt && isAgentGone(this.#options.provider.backendId, code, message)) return this.#finish({ type: "disconnected" });
        if (!this.#prompt && code === codes.signIn) return this.#fail("signed-out", refusedSignIn(error).accountProblem);
        if (this.#prompt || code === codes.quota) this.#fail(this.#prompt ? this.#failureOf(code, message) : "usage-limit");
        else await this.#failStart("start-failed", error);
      }
    } finally {
      clearTimeout(startTimer);
      connection?.close();
    }
  }

  async #openSession(agent: ClientContext, server: McpServerAcpDeclaration | undefined) {
    const { cwd, selection, providerSessionId, released, tools } = this.#options;
    const provider = server && tools ? offering(this.#options.provider, ...tools.map(tool => tool.name)) : this.#options.provider;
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
        ({ sessionId, configOptions: options, availableCommands: this.#commands } = created);
      } else {
        ({ configOptions: options, availableCommands: this.#commands } = await agent.request(methods.agent.session.resume, { ...settings, sessionId }));
      }
    } catch (error) {
      const { code, message } = error as { code?: unknown; message?: unknown };
      if (code === codes.signIn || code === codes.quota) throw error;
      // Without this, a missing sandbox would cost the session.
      if (providerSessionId !== undefined && this.#options.runner && !isSessionGone(code, message) && code !== codes.invalidParams) throw error;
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
    this.#reportInventory();
    return sessionId;
  }

  /** Says nothing before the session is open, because only then its settings are accepted. Between two turns it waits like the selection. */
  #reportInventory() {
    const { suppliedSkills: skills, provider, tools = [] } = this.#options;
    if (!skills || !this.#selection || !this.#turn) return;
    const inventory = takeInventory({ provider, skills, tools, hasLoadedTools: this.#hasLoadedTools, commands: this.#commands });
    if (isDeepStrictEqual(inventory, this.#inventory)) return;
    this.#inventory = inventory;
    this.#emit({ type: "inventory", inventory });
  }

  /** In a discussion nobody is asked about the web, and Claude Code can leave a page to a helper. Without this, nothing would show it. */
  #isHelperWeb(sessionId: string, update: SessionUpdate): update is Extract<SessionUpdate, { sessionUpdate: "tool_call_update" }> {
    const { role, provider } = this.#options;
    if (role !== "brainstorm" || provider.backendId !== "claude-code" || !this.#turn || !this.#children.has(sessionId) || !SessionUpdate.isToolCallUpdate(update)) return false;
    if (webTools.includes(update.name ?? "")) this.#helperWeb.add(update.toolCallId);
    return this.#helperWeb.has(update.toolCallId);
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
    this.#lastSign = performance.now();
    this.#applyUpdate(sessionId, update);
    this.#sawProgress();
  }

  #applyUpdate(sessionId: string, update: SessionUpdate) {
    // Record announced descendants for manual approvals, keeping their output out of the parent reply.
    const root = this.#sessionId ?? this.#options.providerSessionId;
    if (sessionId === root || this.#children.has(sessionId)) {
      if (SessionUpdate.isSubagentUpdate(update)) this.#children.add(update.sessionId);
      if (SessionUpdate.isStateUpdate(update) && StateUpdate.isIdle(update)) {
        for (const work of update.background ?? []) {
          if (BackgroundWork.isSubagent(work)) this.#children.add(work.sessionId);
        }
      }
      if (this.#turn && !this.#stopRequest) this.#permissions.watch(update);
    }
    if (sessionId === this.#sessionId && this.#turn && !this.#stopRequest) this.#sandboxBlocks.watch(update);
    if (sessionId !== this.#sessionId) {
      if (this.#isHelperWeb(sessionId, update)) this.#updates.apply(update);
      else this.#updates.counts.ignored += 1;
      return;
    }
    if (saysAgentIsGone(this.#options.provider.backendId, update)) return;
    if (retriedConnection(update)) this.#agentRetries();
    // Only its provider can send these.
    else if (SessionUpdate.isAgentMessageChunk(update) || SessionUpdate.isAgentThoughtChunk(update)) this.#setLost(false);
    if (this.#turn && this.#prompt && !this.#stopRequest && this.#options.provider.backendId === "claude-code") {
      const finished = this.#checks.apply(update, event => this.#emit(event));
      if (finished) this.#updates.terminalFinished(finished);
    }
    if (SessionUpdate.isStateUpdate(update)) {
      clearTimeout(this.#reportTimer);
      this.#isWorking = !StateUpdate.isIdle(update);
      // A repeated idle with an empty list announces the exit, before Claude starts its own reply.
      if (StateUpdate.isIdle(update) && this.#checks.waiting && !this.#stopRequest && (!update.stopReason || IdleStateUpdate.isEndTurn(update))) {
        // Each idle that ends a Claude answer has its own token counts. List refreshes have none.
        if (IdleStateUpdate.isEndTurn(update) && this.#answers > 0) {
          if (this.#options.octie) this.#emit({type:"usage",usage:readUsage(update,this.#costUsd,this.#answers,this.#earlierUsage)});
          const usage = readUsage(update, this.#costUsd);
          if (usage.models) {
            this.#earlierUsage.push(...usage.models);
            this.#answers -= 1;
          }
        }
        if (this.#checks.needsReport) this.#reportTimer = setTimeout(() => this.#requestReport(), 5000);
        return;
      }
      this.#turn?.update(update);
      this.#deliver();
    } else if (SessionUpdate.isUserMessage(update) || SessionUpdate.isUserMessageChunk(update)) {
      this.#updates.counts.ignored += 1;
      this.#steering.repeated(update);
    }
    else if (SessionUpdate.isConfigOptionUpdate(update)) this.#reportSelection(update.configOptions);
    else if (SessionUpdate.isAvailableCommandsUpdate(update)) {
      this.#updates.counts.ignored += 1;
      this.#commands = update.availableCommands;
      this.#reportInventory();
    }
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
    if (this.#isOver || !turn || this.#stopRequest || withdrawn.aborted || (!parent && !this.#children.has(request.sessionId))) {
      return { outcome: { outcome: "cancelled" as const } };
    }

    const generation = this.#approvalGeneration;
    const policy = await this.#permissions.policy(request, parent, allow?.optionId);
    if (withdrawn.aborted || this.#stopRequest || this.#isOver || turn !== this.#turn || (!parent && !this.#children.has(request.sessionId))) {
      return { outcome: { outcome: "cancelled" as const } };
    }
    if ("allow" in policy) return { outcome: { outcome: "selected" as const, optionId: policy.allow } };
    if ("deny" in policy) {
      this.stats.blockedPermissions++;
      if (this.#options.role === "draft") this.#emit({ type: "activity", activityId: "blocked", tool: "research", title: "Research blocked", status: "failed" });
      else this.#noteRefusal(parent, { by: "octave", what: this.#permissions.block(request) });
      return { outcome: deny ? { outcome: "selected" as const, optionId: deny.optionId } : { outcome: "cancelled" as const } };
    }
    const { command } = policy;
    const { approvedCommands } = this.#options;
    const asked = policy.shell?.text ?? policy.card?.title;
    // Whether it leaves the sandbox or gets more permissions for it. Inside, it would only be stopped again.
    const leaves = asked !== undefined && policy.shell?.outsideSandbox !== false;
    const isApproved = command !== undefined && approvedCommands?.has(command.key);
    if (leaves && !isApproved && (this.#options.role || this.#options.runner) && this.#sandboxBlocks.holdsBack(asked)) {
      return { outcome: deny ? { outcome: "selected" as const, optionId: deny.optionId } : { outcome: "cancelled" as const } };
    }
    // Even an immediate answer can restart an idle agent. Keep the turn open in both cases.
    turn.requestOpened();
    let decision: Decision | undefined;
    if (isApproved) decision = "allow";
    else {
      clearTimeout(this.#progressTimer);
      decision = await this.#permissions.decide(request, withdrawn, policy);
    }
    turn.requestClosed();
    this.#sawProgress();
    // The adapter has to get the decision first. It handles one message after the other.
    setTimeout(() => this.#deliver(), 0);
    // A command that may only run inside the sandbox can still be stopped there.
    if (leaves && decision) this.#sandboxBlocks.asked(asked);
    if (decision === "deny" && asked !== undefined) this.#noteRefusal(parent, { by: "person", what: asked });
    // Never select an adapter's persistent rule, even when remembering a command locally.
    const remember = decision === "allow-session" && !withdrawn.aborted && !this.#stopRequest && !this.#isOver && command;
    if (remember && generation === this.#approvalGeneration) approvedCommands?.add(remember.key);
    const option = decision === "allow" || remember ? allow : decision === "deny" ? deny : undefined;
    return { outcome: option ? { outcome: "selected" as const, optionId: option.optionId } : { outcome: "cancelled" as const } };
  }

  #receiveQuota(type: "answer" | "update", pools: QuotaPool[]) {
    // Told first, so whoever hears that the plan is used up can already read why.
    this.#options.onQuota?.({ type, pools });
    if (isPlanUsedUp(this.#options.provider, pools, this.#selection?.modelId ?? null)) this.#abort("usage-limit");
  }

  #requestReport() {
    if (!this.#turn || !this.#prompt || this.#stopRequest || this.#permissions.pending || !this.#checks.requestReport()) return;
    const { connection, sessionId } = this.#prompt;
    const prompt = promptBlocks("Report the result of the background check that just ended. If the result is unavailable, say so. Do not rerun it.");
    void this.#nextRequest(()=>connection.agent.request(methods.agent.session.prompt, { sessionId, prompt }));
  }

  async #allowRequest() {
    clearTimeout(this.#progressTimer);
    const allowed = await this.#options.allowOctieRequest?.().catch(() => false);
    if (this.#isOver || this.#stopRequest) return false;
    if (!allowed) {
      this.#finish({type:"failed",reason:"token-limit"});
      return false;
    }
    this.#sawProgress();
    return true;
  }

  async #nextRequest(send:()=>Promise<unknown>) {
    try {
      if (this.#options.octie && !await this.#allowRequest()) return;
      await send();
    } catch {this.#abort("backend-error");}
  }

  #checkTokens() {
    if (this.#limits.tokens !== undefined && this.#tokens.total > this.#limits.tokens) this.#abort("token-limit");
  }

  #sawProgress() {
    clearTimeout(this.#progressTimer);
    // Without a connection, there is nothing to wait for but the connection. That has no limit.
    if (this.#isOver || !this.#turn || !this.#prompt || this.#stopRequest || this.#permissions.pending || this.#isLost) return;
    const timeout = !this.#isWorking && this.#checks.hasPending ? this.#limits.backgroundProgress : this.#limits.progress;
    // A timer without an end would fire at once.
    if (timeout === Number.POSITIVE_INFINITY) return;
    const due = performance.now() + timeout;
    this.#progressTimer = setTimeout(() => {
      // Far too late means that the computer slept, and that was no silence of the agent.
      if (performance.now() - due > sleepMargin) this.#sawProgress();
      else this.#abort("no-progress");
    }, timeout);
  }

  /** Claude Code says nothing at all while it tries again, so Octave looks for itself when it gets quiet. */
  #watchConnection() {
    const { reach } = this.#options;
    if (!reach) return;
    this.#lastSign = performance.now();
    const isQuiet = () => performance.now() - this.#lastSign >= this.#limits.quiet;
    const look = async () => {
      if (this.#isLost || isQuiet()) {
        // One failure can be a slow network. While it is down, one is enough.
        const isReached = (await reach()) || (!this.#isLost && (await reach()));
        if (this.#isOver) return;
        if (!isReached) this.#setLost(this.#isLost || isQuiet());
        else if (performance.now() - this.#lastRetry > 2 * this.#limits.quiet) this.#setLost(false);
      }
      this.#reachTimer = setTimeout(() => void look(), this.#isLost ? this.#limits.recheck : this.#limits.quiet / 2);
    };
    this.#reachTimer = setTimeout(() => void look(), this.#limits.quiet);
  }

  /** Codex says so, and waits for the network by itself. Most of the time it is back at once, which nobody needs to hear about. */
  #agentRetries() {
    if (!this.#options.reach) return;
    this.#lastRetry = performance.now();
    this.#retryTimer ??= setTimeout(() => this.#setLost(true), Math.min(3000, this.#limits.quiet));
  }

  #setLost(isLost: boolean) {
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    if (this.#isLost === isLost || (isLost && (!this.#turn || this.#stopRequest))) return;
    this.#isLost = isLost;
    this.#emit({ type: "connection", state: isLost ? "lost" : "connected" });
    this.#sawProgress();
  }

  #failureOf(code: unknown, message: unknown): RunFailure {
    if (code === codes.quota) return "usage-limit";
    // Nobody can prove who they are without a connection.
    if (this.#isLost) return "connection-lost";
    if (code === codes.signIn) return "signed-out";
    return isConnectionProblem(message) ? "connection-lost" : "backend-error";
  }

  #abort(reason: RunFailure) {
    this.#stop({ type: "failed", reason });
  }

  /** The first stop owns the deadline and the failure reason, even if a person also clicks Stop. */
  #stop(end: StopRequest) {
    if (this.#isOver || this.#stopRequest) return;
    this.#stopRequest = end;
    if (!this.#prompt && end.type === "failed") return this.#finish(end);
    this.#permissions.expireAll();
    this.#steering.returnHeld();
    // Before the prompt, #run observes the stop without sending anything.
    if (this.#prompt) {
      const { connection, sessionId } = this.#prompt;
      void connection.agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => {});
    }
    this.#cancelTimer = setTimeout(() => this.#finish(end), this.#limits.cancel);
  }

  /** Sends waiting messages, as soon as they can join the turn that runs. */
  #deliver() {
    if (this.#isOver || !this.#turn || !this.#prompt?.inserted || !this.#isWorking || this.#stopRequest) return;
    // A loss also takes back the permission that a message waited for. That may not send it into nowhere.
    if (this.#prompt.connection.signal.aborted) return;
    if (this.#options.provider.holdsSteeringForPermission && this.#permissions.pending) return;
    this.#steering.send(this.#prompt.connection.agent, this.#prompt.sessionId);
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
    void turn?.ended.then(async (end) => {
      if (turn !== this.#turn || this.#isOver) return;
      // Before the run is over, because afterwards the person would have to ask for another try.
      const stopped = IdleStateUpdate.isEndTurn(end) && !this.#stopRequest ? await this.#sandboxBlocks.take() : undefined;
      if (turn !== this.#turn || this.#isOver) return;
      if (this.#goOn(end, stopped)) return;
      this.#complete(end);
      // Paid credits can take over when a plan is used up, so nothing may start the next turn.
      if (this.#isUsedUp() && this.#steering.pending.length > 0) this.#abort("usage-limit");
      this.#closeIfSettled();
    });
  }

  #noteRefusal(parent: boolean, refusal: Refusal) {
    if (parent && (this.#options.role === "brainstorm" || this.#options.runner)) this.#refusals.push(refusal);
  }

  /**
   * Codex often offers no other refusal than one that ends its turn, with the rest of the work undone. In Brainstorm and on a
   * runner it goes on in another turn of the same run. Only that turn can say who refused. The same holds for an address that was
   * allowed after its command had given up, and for commands in `stopped`, which the sandbox stopped and nobody was asked about,
   * and for a request that would have repeated completed steps.
   * Returns whether there is such a turn.
   */
  #goOn(end: IdleStateUpdate, stopped: StoppedCommand[] = []) {
    const refusals = this.#refusals;
    this.#refusals = [];
    const opened = this.#permissions.takeOpened();
    if (this.#stopRequest || !this.#prompt || this.#isUsedUp()) return false;
    const isRefused = IdleStateUpdate.isCancelled(end) && refusals.length > 0;
    const held = this.#sandboxBlocks.takeHeld();
    const isStopped = stopped.length > 0 || held.length > 0;
    if (!isRefused && !isStopped && !(opened.length > 0 && IdleStateUpdate.isEndTurn(end))) return false;
    // An answer of the person is no loop of the agent.
    if ((isRefused || isStopped) && !(this.#options.runner && refusals.some(({ by }) => by === "person"))) {
      if (this.#continuations >= maxContinuations[this.#options.runner ? "onRunner" : "here"]) return false;
      this.#continuations += 1;
    }
    if (this.#options.octie) this.#emit({type:"usage",usage:readUsage(end,this.#costUsd,this.#answers,this.#earlierUsage)});
    const { models } = readUsage(end, null);
    if (models) {
      this.#earlierUsage.push(...models);
      this.#answers = Math.max(0, this.#answers - 1);
    }
    // The usage of the run then says that it leaves something out.
    else this.#answers += 2;
    this.#turn?.dispose();
    this.#turn = new Turn();
    this.#follow();
    const { connection, sessionId } = this.#prompt;
    const notes = [isRefused && afterRefusal(refusals, opened), isStopped && afterSandbox(this.#options.provider.backendId, stopped, held, isRefused ? [] : opened)].filter((note) => note !== false);
    const prompt = promptBlocks(notes.join("\n\n") || afterOpening(opened));
    this.#sawProgress();
    void this.#nextRequest(()=>connection.agent.request(methods.agent.session.prompt, { sessionId, prompt }));
    return true;
  }

  #isUsedUp() {
    return this.#lastEnd?.type === "failed" && this.#lastEnd.reason === "usage-limit";
  }

  #complete(end: IdleStateUpdate) {
    const usage = readUsage(end, this.#costUsd, this.#answers, this.#earlierUsage);
    this.#earlierUsage.length = 0;
    if (Object.values(usage).some((value) => value !== null)) this.#emit({ type: "usage", usage });
    this.#endTurn(this.#outcome(end));
  }

  #outcome(end: IdleStateUpdate): SessionEnd {
    if (IdleStateUpdate.isError(end)) {
      if (isAgentGone(this.#options.provider.backendId, end.error?.code, end.error?.message)) return this.#stopRequest ?? { type: "disconnected" };
      return { type: "failed", reason: this.#failureOf(end.error?.code, end.error?.message) };
    }
    if (this.#stopRequest?.type === "failed") return this.#stopRequest;
    if (IdleStateUpdate.isCancelled(end)) return { type: "cancelled" };
    return IdleStateUpdate.isEndTurn(end) || !end.stopReason ? { type: "completed" } : { type: "failed", reason: "stopped-early" };
  }

  #endTurn(end: SessionEnd) {
    const turn = this.#turn;
    if (!turn) return;
    this.#permissions.expireAll();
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

  #fail(reason: RunFailure, accountProblem?: AccountProblem, startError?: AgentStartError) {
    this.#finish({ type: "failed", reason, ...(accountProblem && { accountProblem }), ...(startError && { startError }) });
  }

  /** `error` is what the agent answered, if it did. */
  async #failStart(reason: RunFailure, error?: unknown, accountProblem?: AccountProblem) {
    if (this.#isOver || !this.#options.runner || (reason !== "start-failed" && reason !== "start-timeout")) return this.#fail(reason, accountProblem);
    const startError = await explainStart(this.#options.adapter, error);
    if (this.#stopRequest) return this.#finish(this.#stopRequest);
    // One that was only slow did not refuse anything.
    this.#fail(reason, accountProblem, reason === "start-timeout" && startError.reason === null ? undefined : startError);
  }

  #finish(how: SessionEnd) {
    if (this.#isOver) return;
    const end: SessionEnd = !this.#prompt && (how.type === "failed" || how.type === "cancelled") ? { ...how, isUnsent: true } : how;
    this.#permissions.expireAll();
    this.#isOver = true;
    for (const timer of [this.#reachTimer, this.#retryTimer, this.#reportTimer, this.#progressTimer, this.#cancelTimer, this.#settleTimer]) clearTimeout(timer);
    this.#steering.lost();
    if (this.#turn) {
      this.#turn.dispose();
      this.#turn = undefined;
      this.#options.onEvent({ type: "ended", end });
    }
    Object.assign(this.stats, this.#updates.counts);
    this.#end.resolve(end);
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
