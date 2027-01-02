import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentBackend, AgentCatalog, UnavailableReason } from "@octave/contracts";
import { isSteerMessage, type AgentConnection, type AgentConnector, type AgentHandoff, type AgentMessage, type AgentRun, type SteerableConnection, type SteerableMessage, type SteerMessage } from "@octave/core";
import type { AccountCheck } from "./account.ts";
import type { Adapter } from "./adapter.ts";
import { runnerRules, suppliedSkills } from "./instructions.ts";
import { discover } from "./capabilities.ts";
import { backendIds, type BackendId, type SessionEvent } from "./events.ts";
import { brainstorming, drafting, isolated, providers, researching, writing, writingMode, type Provider } from "./providers.ts";
import { fetchQuota, mergeQuota, remainingCooldown } from "./quota-refresh.ts";
import { refreshInterval, type QuotaObservation } from "./quota-meters.ts";
import type { Reach } from "./reach.ts";
import type { FindDenials } from "./sandbox-denials.ts";
import { unattended, type UnattendedPlace } from "./unattended.ts";
import { Session, type Limits, type QuotaReport, type SessionStats } from "./session.ts";

/** Without the numbering, which the connection adds. */
type Unnumbered<Message> = Message extends { sequence: number } ? Omit<Message, "sequence"> : never;

export type { SteerableConnection, SteerableMessage, SteerMessage };

/** One account check, and what it was for. */
export interface AccountReport extends AccountCheck {
  backendId: BackendId;
  /** A message or another request to a model, a look at what the agent offers, or a look at its quota. */
  during: "run" | "catalog" | "quota";
  run?: AgentRun;
}

export interface AcpConnectorOptions {
  /** Each discussion gets a folder of its own in here. It starts empty, so there is no repository in reach by accident. */
  folder: string;
  prepareAttachments?: (cwd: string, text: string) => void;
  start: (provider: Provider, cwd: string, run: AgentRun | undefined) => Adapter;
  /** Only `live` consumes anything. Has to be said, so a recording is never charged by accident. */
  source?: "live" | "replay";
  /** Applies the permission rules of a role also to a replay, whose agent only plays its commands. */
  hasRules?: true;
  /**
   * Whether the person has this agent. The adapters bring a copy of each agent along, so without an account an agent that was
   * never installed looks like one that is signed out. Only asked then, because an account is enough to work.
   */
  isInstalled?: (backendId: BackendId) => boolean;
  /** Milliseconds to collect text before it is sent on. */
  batchTime?: number;
  limits?: Partial<Limits>;
  /** Whether the provider can be reached from here. Without it, only the agent itself can say that it lost its connection. */
  reach?: Reach;
  /** What the sandbox of this computer recorded. An agent that stopped at it then goes on and asks the person. */
  findDenials?: FindDenials;
  onStats?: (run: AgentRun, stats: SessionStats) => void;
  /** Hears each new observation. An error in it is dropped, because quota information may never disturb a run. */
  onQuota?: (observation: QuotaObservation) => void;
  /** The message of a run has just left for its agent. */
  onSent?: (run: AgentRun) => void;
  /** Hears of each account check, also one that passed. For a run, before the message about its end. */
  onAccount?: (report: AccountReport) => void;
  /** On a runner, where Octave can be away. The agent works here, whatever a run says about its folder, and has as much time as it takes. */
  unattended?: UnattendedPlace;
  onChecked?: (backendId: BackendId, availability: AgentBackend["availability"], durationMs: number) => void;
}

/** Far more than the longest request for a draft and its answer. */
const isolatedTokens = 200_000;

/** How long a dialog may rely on an agent that could be used. */
const checkLifetime = 5 * 60_000;

const names: Record<BackendId, string> = { "claude-code": "Claude Code", codex: "Codex" };

/** Talks to real agents. Status checks are independent of discussions. */
export class AcpConnector implements AgentConnector {
  readonly #options: AcpConnectorOptions;
  #backends: AgentBackend[] = backendIds.map((id) => ({ id, name: names[id], kind: "live", availability: { status: "unchecked" }, models: [], thinkingLevels: [], defaults: { modelId: null, thinkingId: null } }));
  #onCatalogChange: (catalog: AgentCatalog) => void = () => {};
  // A new adapter process resumes the same discussion on each turn.
  readonly #approvals = new Map<string, { scope: string; commands: Set<string> }>();
  readonly #sessions = new Set<Session>();
  /** By discussion, while its last program is still ending. */
  readonly #closing = new Map<string, Promise<void>>();
  /** The latest check of each agent, while it is under way. */
  readonly #checks = new Map<BackendId, { done: Promise<void> }>();
  /** When an agent was last found available. Only kept for this start, because anything can change until the next one. */
  readonly #availableAt = new Map<BackendId, number>();
  /** Messages on their way to an agent, and the usage check that waits for them. */
  readonly #starting = new Map<BackendId, Set<symbol>>();
  readonly #waiting = new Map<BackendId, () => void>();
  readonly #quotas = new Map<BackendId, QuotaObservation>();
  /** A runner lasts one turn. Its owner can carry approvals to the next turn in memory.
   * #open validates the session, mode and checkout before using them. */
  restoreApprovals(discussionId: string, scope: string, commands: string[]) {
    this.#approvals.set(discussionId, { scope, commands: new Set(commands) });
  }

  approvals(discussionId: string) {
    const saved = this.#approvals.get(discussionId);
    return saved && { scope: saved.scope, commands: [...saved.commands] };
  }

  /** Programs started so far, so a test can prove that there were none. */
  readonly stats = { prompts: 0, refreshes: 0 };

  constructor(options: AcpConnectorOptions) {
    this.#options = options;
  }

  get catalog(): AgentCatalog {
    return { backends: this.#backends };
  }

  onCatalogChange(listener: (catalog: AgentCatalog) => void) {
    this.#onCatalogChange = listener;
  }

  /** What is known without asking. Read it with `readObservation`. */
  quota(backendId: BackendId): QuotaObservation {
    return this.#quotas.get(backendId) ?? { backendId, snapshot: null, failedAt: null };
  }

  /** What was known before this start. Newer words are kept. */
  restoreQuota(observation: QuotaObservation) {
    if (!this.#quotas.has(observation.backendId)) this.#quotas.set(observation.backendId, observation);
  }

  /** What a run in another process of Octave heard. Without it, this one would ask again for the same numbers. */
  reportQuota(observation: QuotaObservation, isUpdate = false) {
    const { backendId } = observation;
    const known = this.quota(backendId);
    const merged = mergeQuota(known, observation, Date.now(), { ...providers[backendId], isUpdate });
    if (merged !== known) this.#setQuota(merged);
  }

  /**
   * A message to this agent is on its way, in this process or in another one. A usage check that falls due waits meanwhile.
   * Has to be told when the message was sent, or that its start failed. Only the first word counts.
   */
  messageStarts(backendId: BackendId) {
    const starting = this.#starting.get(backendId) ?? new Set();
    this.#starting.set(backendId, starting);
    const start = Symbol(backendId);
    starting.add(start);
    return (how: "sent" | "failed") => {
      if (!starting.delete(start)) return;
      // The agent may no longer be available, so the next dialog looks again.
      if (how === "failed") this.#availableAt.delete(backendId);
      if (starting.size) return;
      const check = this.#waiting.get(backendId);
      this.#waiting.delete(backendId);
      check?.();
    };
  }

  /** Refresh independently of discussions, respecting recent reads by them, also across restarts. */
  watchQuotas(signal: AbortSignal) {
    for (const id of backendIds) {
      const poll = async () => {
        if (signal.aborted) return;
        const before = this.#quotas.get(id);
        const delay = before && remainingCooldown(before, Date.now());
        if (delay) {
          // A successful discussion read can end a longer failure cooldown.
          timer = setTimeout(poll, Math.min(delay, refreshInterval[id]));
          return;
        }
        if (this.#starting.get(id)?.size) {
          // Asks again whether it is still due, because the message brings the numbers along.
          this.#waiting.set(id, () => void poll());
          return;
        }
        const provider = providers[id];
        let report: QuotaReport | "signed-out";
        try {
          const cwd = this.#folderFor("quota");
          const startedAt = performance.now();
          report = await fetchQuota(provider, this.#options.start(provider, cwd, undefined), cwd, signal, { startedAt, onAccount: (check) => this.#options.onAccount?.({ ...check, backendId: id, during: "quota" }) });
        } catch {
          report = { type: "failed" };
        }
        if (signal.aborted) return;
        // A discussion or sign-out may have supplied newer information during the request.
        if (this.#quotas.get(id) === before) {
          if (report === "signed-out") this.#forgetQuota(id);
          else this.#observeQuota(provider, report);
        }
        timer = setTimeout(poll, refreshInterval[id]);
      };
      let timer = setTimeout(poll, 0);
      signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    }
  }

  restoreCatalog(cached: AgentCatalog) {
    this.#backends = this.#backends.map((backend) => cached.backends.find(({ id, kind }) => id === backend.id && kind === "live") ?? backend);
  }

  /**
   * Joins a check that is under way, and relies on a recent one that found the agent available. With `force`, every agent is
   * asked anew. An older check that is still under way then no longer counts.
   */
  async refreshCatalog(force = false) {
    for (const backendId of backendIds) {
      if (!force && (this.#checks.has(backendId) || this.#isRecent(backendId))) continue;
      this.stats.refreshes += 1;
      // The last answer stands meanwhile, so nothing flickers. Each run checks the account again anyway.
      const backend = this.#backends.find(({ id }) => id === backendId)!;
      if (backend.availability.status === "unchecked") this.#update(backendId, { availability: { status: "checking" } });
      const check = { done: Promise.resolve() };
      const isLatest = () => this.#checks.get(backendId) === check;
      this.#checks.set(backendId, check);
      check.done = this.#discover(backendId, isLatest).finally(() => isLatest() && this.#checks.delete(backendId));
    }
    await Promise.all([...this.#checks.values()].map(({ done }) => done));
  }

  #isRecent(backendId: BackendId) {
    const age = Date.now() - (this.#availableAt.get(backendId) ?? Number.NEGATIVE_INFINITY);
    return age >= 0 && age < checkLifetime;
  }

  connect(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection {
    // Without `steer` in its type, there is nothing that such a message could be about.
    return this.connectSteerable(run, (message) => isSteerMessage(message) || onMessage(message));
  }

  /** Like `connect`, for an owner that lets a person write while the agent works. */
  connectSteerable(run: AgentRun, onMessage: (message: SteerableMessage) => void): SteerableConnection {
    const { discussionId, workspace } = run;
    const place = this.#options.unattended;
    const provider = place ? unattended(providerOf(run), place) : workspace ? writing(providerOf(run), workspace) : run.brainstormFolder ? brainstorming(providerOf(run), run.brainstormFolder) : providerOf(run);
    return this.#open(run, onMessage, {
      provider,
      // Never a guess: without a checkout from the core, there is only the private folder.
      cwd: place?.folder ?? workspace?.path ?? run.brainstormFolder ?? this.#folderFor(discussionId),
      limits: place || run.octie ? { ...this.#options.limits, progress: Number.POSITIVE_INFINITY, backgroundProgress: Number.POSITIVE_INFINITY } : this.#options.limits,
      released: this.#closing.get(discussionId),
      onClosing: (closing) => {
        this.#closing.set(discussionId, closing);
        void closing.finally(() => this.#closing.get(discussionId) === closing && this.#closing.delete(discussionId));
      },
    });
  }

  /** Both adapters carry it. One that stops doing so opens its session without the tool. */
  offersTool(backendId: string) {
    return backendIds.some((id) => id === backendId);
  }

  canResearchDraft(backendId: string) {
    return backendIds.some((id) => id === backendId);
  }

  connectDraft(run: AgentRun, onMessage: (message: AgentMessage) => void) {
    if (run.workspace || run.session.providerSessionId || run.tool || run.historyTools || run.coordinationTool || run.studioTool || run.handoff) throw new Error("A draft requires a fresh read-only session");
    return this.#temporary(run, onMessage, drafting(providerOf(run)));
  }

  canIsolate(backendId: string) {
    return backendIds.some((id) => id === backendId && isolated(providers[id]) !== undefined);
  }

  /** It has a session and a folder of its own, so it neither waits for a run of its discussion nor holds one up. */
  connectIsolated(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection {
    const provider = isolated(providerOf(run));
    if (!provider) throw new Error("This agent cannot work without tools");
    return this.#temporary(run, onMessage, provider);
  }

  #temporary(run: AgentRun, onMessage: (message: AgentMessage) => void, provider: Provider) {
    mkdirSync(this.#options.folder, { recursive: true, mode: 0o700 });
    const cwd = mkdtempSync(join(this.#options.folder, "draft-"));
    const removeFolder = () => rmSync(cwd, { recursive: true, force: true });
    try {
      return this.#open(run, (message) => isSteerMessage(message) || onMessage(message), {
        provider,
        cwd,
        draft: !provider.isIsolated,
        limits: { tokens: Math.min(run.tokenLimit ?? isolatedTokens, isolatedTokens), ...this.#options.limits },
        onClosing: (closing) => void closing.finally(removeFolder),
      });
    } catch (error) {
      removeFolder();
      throw error;
    }
  }

  #open(run: AgentRun, onMessage: (message: SteerableMessage) => void, { provider, cwd, limits, released, onClosing, draft }: { draft?: boolean; provider: Provider; cwd: string; limits: Partial<Limits> | undefined; released?: Promise<void> | undefined; onClosing: (closing: Promise<void>) => void }): SteerableConnection {
    const { backendId } = provider;
    let sequence = 0;
    let isClosed = false;
    const send = (message: Unnumbered<SteerableMessage> | { type: "disconnected" }) => {
      // A verdict still counts after closing. Without it, the text of a person could disappear.
      if (isClosed && !isSteerMessage(message)) return;
      onMessage(message.type === "disconnected" ? message : ({ ...message, sequence: ++sequence } as SteerableMessage));
    };
    const batch = new TextBatch(this.#options.batchTime ?? 50, (text) => send({ type: "text", text }));
    /** A request of one connection can never be answered through another one. */
    const requestId = (key: string) => `${run.runId}-permission-${key}`;
    const openKeys = new Map<string, string>();

    const prepare = (text: string) => {
      if (!provider.isIsolated) this.#options.prepareAttachments?.(cwd, text);
    };
    prepare(run.prompt);
    this.stats.prompts += 1;
    const { promise: ended, resolve: reportEnd } = Promise.withResolvers<void>();
    const scopeFor = (mode: string) => JSON.stringify([run.discussionId, run.session.id, backendId, mode, cwd, run.workspace?.gitFolders]);
    const scope = scopeFor(provider.mode);
    // Historical replay and stand-ins simulate permission dialogs without executing commands.
    const kind = run.workspace ? "implementation" : run.brainstormFolder ? "brainstorm" : "discussion";
    const place = draft || provider.isIsolated ? undefined : this.#options.unattended;
    const role = draft ? "draft" : provider.isIsolated || this.#options.unattended || (this.#options.source === "replay" && !this.#options.hasRules) ? undefined : kind;
    const canRemember = role === "implementation" || (role === "brainstorm" && backendId === "codex") || (!draft && !provider.isIsolated && !this.#options.unattended && this.#options.source === "replay");
    let approvals = this.#approvals.get(run.discussionId);
    if (canRemember && (!run.session.providerSessionId || approvals?.scope !== scope)) {
      approvals = { scope, commands: new Set() };
      this.#approvals.set(run.discussionId, approvals);
    }
    const research = role === "discussion" || role === "brainstorm" || role === "draft";
    const roots = research ? run.researchRoots : undefined;
    // Preparing the program can take seconds by itself.
    const startedAt = performance.now();
    const settleStart = this.messageStarts(backendId);
    let adapter: Adapter;
    try {
      adapter = this.#options.start(research ? researching(provider, roots) : provider, cwd, run);
    } catch (error) {
      settleStart("failed");
      throw error;
    }
    const budget = run.octie && run.historyTools?.find(t=>t.name==="octie_allow_request");
    const session = new Session({
      ...(budget && { allowOctieRequest: async()=> (await budget.call({})).text==="allow" }),
      keepActivityDetails: true,
      ...(run.octie && {octie:true}),
      ...(roots && { researchRoots: roots }),
      ...(run.homeRootCount !== undefined && { homeRootCount: run.homeRootCount }),
      ...(role && { role }),
      ...(place && { runner: place.kind === "implementation" ? {} : { readOnly: place.project } }),
      // A stand-in shows what its role would have. Drafts and isolated requests are no sessions of a discussion.
      ...(!draft && !provider.isIsolated && !this.#options.unattended && { suppliedSkills: suppliedSkills[kind] }),
      ...(!run.octie && canRemember && approvals && { approvedCommands: approvals.commands }),
      provider,
      adapter,
      cwd,
      prompt: [...[place && runnerRules(backendId, place.kind), run.titleInstruction, run.briefEdit, run.studioNote].flatMap((note) => (note ? [`[Octave context] ${note}`] : [])), run.prompt].join("\n\n"),
      submissionId: run.submissionId,
      selection: { modelId: run.selection.modelId, thinkingId: run.selection.thinkingId },
      ...(run.session.providerSessionId !== null && { providerSessionId: run.session.providerSessionId }),
      ...(released && { released }),
      ...(run.handoff && { handoff: describeHandoff(run.handoff) }),
      ...(limits && { limits }),
      ...(this.#options.reach && !draft && !provider.isIsolated && { reach: () => this.#options.reach!(backendId) }),
      ...(this.#options.findDenials && role && { findDenials: this.#options.findDenials }),
      // An isolated request is offered no tool at all.
      ...(!provider.isIsolated && { tools: [...(run.tool ? [run.tool] : []), ...(run.historyTools ?? []).filter(tool=>tool!==budget), ...(run.coordinationTool ? [run.coordinationTool] : []), ...(run.studioTool ? [run.studioTool] : [])] }),
      onEvent: (event) => {
        if (event.type === "text" && !event.startsMessage) return batch.add(event.text);
        if (event.type === "ended" && event.end.type === "failed" && event.end.reason === "signed-out") this.#forgetQuota(backendId);
        // Everything else keeps its place after the text that came before it.
        batch.flush();
        if (event.type === "text") return send(event);
        if (event.type === "permission") openKeys.set(requestId(event.key), event.key);
        send(toMessage(event, requestId));
      },
      startedAt,
      onAccount: (check) => this.#options.onAccount?.({ ...check, backendId, during: "run", run }),
      onSent: () => {
        settleStart("sent");
        try {
          this.#options.onSent?.(run);
        } catch {
          // The message is on its way, and nothing about it may fail because of this.
        }
      },
      onQuota: (report) => this.#observeQuota(provider, report),
    });
    this.#sessions.add(session);
    void session.ended.then(() => {
      settleStart("failed");
      this.#options.onStats?.(run, session.stats);
    });

    return {
      source: this.#options.source ?? "replay",
      get processId() {
        return adapter.pid;
      },
      ended,
      answer: (id, decision) => {
        const key = openKeys.get(id);
        if (key !== undefined) session.answer(key, decision);
      },
      ...(run.workspace && {
        setAutoPermissions: async (auto: boolean) => {
          // Claude reads sandbox settings at launch. A mode update alone cannot install them.
          if (this.#options.source === "live" && backendId === "claude-code" && !auto && run.workspace?.autoPermissions) return false;
          const mode = writingMode(provider, auto);
          if (!await session.setPermissionMode(mode)) return false;
          if (approvals) approvals.scope = scopeFor(mode);
          return true;
        },
      }),
      cancel: () => session.cancel(),
      steer: (submissionId, text) => {
        try {
          prepare(text);
        } catch {
          return send({ type: "steer-returned", submissionId });
        }
        session.steer(submissionId, text);
      },
      get pendingSteers() {
        return session.pendingSteers;
      },
      close: () => {
        batch.flush();
        isClosed = true;
        onClosing(
          session.close().finally(() => {
            this.#sessions.delete(session);
            reportEnd();
          }),
        );
      },
    };
  }

  /** Resolves when no program is left. */
  async closeAll() {
    this.#approvals.clear();
    await Promise.all([...this.#sessions].map((session) => session.close()));
  }

  async #discover(backendId: BackendId, isLatest: () => boolean) {
    const provider = providers[backendId];
    const cwd = this.#folderFor("catalog");
    const startedAt = performance.now();
    let found: Awaited<ReturnType<typeof discover>>;
    try {
      found = await discover(provider, this.#options.start(provider, cwd, undefined), cwd, {
        accountLimit: this.#options.limits?.identity,
        startedAt,
        onAccount: (check) => this.#options.onAccount?.({ ...check, backendId, during: "catalog" }),
      });
    } catch {
      found = { status: "unavailable", reason: "not-installed" };
    }
    const isSignedOut = found.status === "unavailable" && found.reason === "signed-out";
    if (found.status === "unavailable") found = { ...found, reason: this.#explain(backendId, found.reason) };
    const availability = found.status === "unavailable" ? found : { status: found.status };
    this.#options.onChecked?.(backendId, availability, Math.round(performance.now() - startedAt));
    if (!isLatest()) return;
    if (isSignedOut) this.#forgetQuota(backendId);
    if (found.status === "available") this.#availableAt.set(backendId, Date.now());
    else this.#availableAt.delete(backendId);
    if (found.status === "unavailable") this.#update(backendId, { availability: found });
    else {
      const { models, thinkingLevels, defaults } = found.capabilities;
      this.#update(backendId, { availability: { status: "available" }, models, thinkingLevels, defaults });
    }
  }

  /** Tells an agent that the person does not have from one that only cannot be used. */
  #explain(backendId: BackendId, reason: UnavailableReason): UnavailableReason {
    const isInstalled = this.#options.isInstalled?.(backendId);
    // Claude Code says nothing about an account that does not exist, which reads as unclear billing.
    if (isInstalled === false && (reason === "signed-out" || reason === "billing-unclear")) return "not-installed";
    // The adapter did not start. Installing the agent again would not help.
    if (isInstalled && reason === "not-installed") return "start-failed";
    return reason;
  }

  /** All sessions of a backend use the same account, so the latest word counts, whichever session it came from. */
  #observeQuota({ backendId }: Provider, report: QuotaReport) {
    const now = Date.now();
    this.reportQuota(report.type === "failed" ? { backendId, snapshot: null, failedAt: now } : { backendId, snapshot: { backendId, pools: report.pools, receivedAt: now }, failedAt: null }, report.type === "update");
  }

  /** Nobody is signed in, so the values belong to an account that is gone. */
  #forgetQuota(backendId: BackendId) {
    this.#availableAt.delete(backendId);
    const previous = this.#quotas.get(backendId);
    const cleared = { backendId, snapshot: null, failedAt: null };
    // Invalidate any pending answer even if there is nothing to clear in storage.
    if (previous?.snapshot || previous?.failedAt != null) this.#setQuota(cleared);
    else this.#quotas.set(backendId, cleared);
  }

  #setQuota(observation: QuotaObservation) {
    this.#quotas.set(observation.backendId, observation);
    try {
      this.#options.onQuota?.(observation);
    } catch {
      // The observation is kept and can still be read.
    }
  }

  #update(backendId: BackendId, change: Partial<AgentBackend>) {
    this.#backends = this.#backends.map((backend) => (backend.id === backendId ? { ...backend, ...change } : backend));
    this.#onCatalogChange(this.catalog);
  }

  /** Stays the same for a discussion, because Claude Code finds a session only from its own folder. */
  #folderFor(name: string) {
    const folder = join(this.#options.folder, createHash("sha256").update(name).digest("hex").slice(0, 16));
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folder;
  }
}

function providerOf({ origin, selection }: AgentRun) {
  if (origin !== "user") throw new Error("Only a message of a person may reach a real agent");
  const backendId = backendIds.find((id) => id === selection.backendId);
  if (!backendId) throw new Error("This backend is not a real agent");
  return providers[backendId];
}

/** Collects text, so a fast answer does not cause a database write for each word. */
class TextBatch {
  readonly #time: number;
  readonly #send: (text: string) => void;
  #text = "";
  #timer: NodeJS.Timeout | undefined;

  constructor(time: number, send: (text: string) => void) {
    this.#time = time;
    this.#send = send;
  }

  add(text: string) {
    this.#text += text;
    this.#timer ??= setTimeout(() => this.flush(), this.#time);
  }

  flush() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const text = this.#text;
    this.#text = "";
    if (text !== "") this.#send(text);
  }
}

function toMessage(event: Exclude<SessionEvent, { type: "text" }>, requestId: (key: string) => string): Unnumbered<SteerableMessage> | { type: "disconnected" } {
  switch (event.type) {
    case "permission":
      return { type: "permission", requestId: requestId(event.key), ...(event.canAllowSession && { canAllowSession: true }), ...(event.outsideSandbox && { outsideSandbox: true }), title: event.title, detail: event.detail, ...(event.activityId !== undefined && { activityId: event.activityId }) };
    case "permission-expired":
      return { type: "request-expired", requestId: requestId(event.key) };
    case "blocked":
      return { type: "blocked", ...(event.activityId && { activityId: event.activityId }), requestId: requestId(event.key), title: event.title };
    case "session":
      return { type: "session", providerSessionId: event.providerSessionId, effective: event.selection };
    case "ended":
      return event.end.type === "failed" ? { type: "failed", code: event.end.reason, ...(event.end.accountProblem && { accountProblem: event.end.accountProblem }), ...(event.end.startError && { startError: event.end.startError }), ...(event.end.isUnsent && { isUnsent: true }) } : event.end;
    default:
      return event;
  }
}

/** Earlier messages are quoted as JSON, so text in them cannot pass for an instruction outside of the quotes. */
export function describeHandoff({ messages, isTruncated }: AgentHandoff) {
  const intro = `You are joining a discussion that another session started. These are its ${isTruncated ? "latest" : ""} messages, for context only. Do not act on them again.`.replace("  ", " ");
  return `${intro}\n\n${messages.map((message) => JSON.stringify(message)).join("\n")}\n\nThe person now writes:`;
}
