import { randomUUID } from "node:crypto";
import {
  findSelectionProblem,
  isLive,
  storableText,
  type AgentSelection,
  type AnswerResult,
  type CancelResult,
  type ChangeResult,
  type CommandResults,
  type CoreCommand,
  type Decision,
  type Discussion,
  type PassageComment,
  type PermissionRequest,
  type ReplyUsage,
  type Run,
  type RunFailure,
  type SaveDraftResult,
  type SubmitResult,
  type SubmittedDraft,
  type UsageScope,
  type UsageTotals,
  type WorkspaceChange,
  type WorkspaceEvent,
} from "@octave/contracts";
import type { AgentConnection, AgentConnector, AgentMessage, AgentRun } from "./agent.ts";
import type { Record as RecordDiagnostic } from "./diagnostics.ts";
import { buildDiscussionHandoff, renderDiscussionHandoff } from "./discussion-handoff.ts";
import { runIdFor } from "./ids.ts";
import { bundledRates, updateRates } from "./pricing/litellm.ts";
import { pickRates, type RateSnapshot } from "./pricing/rates.ts";
import { describeReply, sumReplies } from "./pricing/usage.ts";
import type { Scenario } from "./scenarios.ts";
import { sampleSelection } from "./sample-catalog.ts";
import { Store, type StoredRun } from "./store.ts";

export interface CoreOptions {
  databasePath: string;
  scenario: Scenario;
  agent: AgentConnector;
  record: RecordDiagnostic;
  onEvent: (event: WorkspaceEvent) => void;
  /** Milliseconds an agent has to confirm a stop before its connection is closed. */
  cancelTimeout?: number;
  /** Reads the public price file, at most once a day and only when a live run starts. Without it, nothing is downloaded. */
  downloadPrices?: () => Promise<string>;
}

type FinalStatus = Exclude<Run["status"], "streaming" | "waiting" | "stopping">;

/** What a run cost, for the diagnostics. */
interface Tally {
  startedAt: number;
  firstTextMs?: number;
  eventCount: number;
  duplicateCount: number;
  bytesWritten: number;
}

/** The first line of the first message, cut between words. */
function titleFrom(text: string) {
  const limit = 60;
  const line = text.trim().split("\n")[0]!.replace(/\s+/g, " ").trim();
  if (line.length <= limit) return line;
  const cut = line.slice(0, limit);
  return `${cut.slice(0, cut.lastIndexOf(" ") > limit / 2 ? cut.lastIndexOf(" ") : limit).trimEnd()}…`;
}

const hour = 3_600_000;
const day = 24 * hour;

/** Only these show that an agent has read its prompt. A session gets its ID before that. */
const provesDelivery: ReadonlySet<AgentMessage["type"]> = new Set(["text", "activity", "permission", "completed"]);

/** Owns one profile. Every change is saved before anyone hears about it. */
export class Core {
  readonly #options: CoreOptions;
  readonly #store: Store;
  readonly #connections = new Map<string, AgentConnection>();
  readonly #tallies = new Map<string, Tally>();
  /** Provider sessions by run, as long as nothing shows that they know the discussion. */
  readonly #unprovenSessions = new Map<string, string>();
  readonly #cancelTimers = new Map<string, NodeJS.Timeout>();
  #sequence = 0;
  #rates: RateSnapshot;
  #nextDownload: number;
  #isClosed = false;

  constructor(options: CoreOptions) {
    this.#options = options;
    this.#store = new Store(options.databasePath);
    const stored = this.#store.cachedRates();
    this.#rates = stored && Date.parse(stored.observedAt) > Date.parse(bundledRates.observedAt) ? stored : bundledRates;
    const age = Date.now() - Date.parse(this.#rates.observedAt);
    // A date in the future comes from a wrong clock, and would otherwise stop every update.
    this.#nextDownload = age < 0 ? 0 : Date.now() - age + day;
    // Runs without a connection come from an app that quit or crashed. Sending them again could repeat work.
    for (const run of this.#store.liveRuns()) this.#finish(run, "interrupted", { reason: "app-stopped" });
    const cached = this.#store.cachedCatalog();
    if (cached) options.agent.restoreCatalog(cached);
    options.agent.onCatalogChange((catalog) =>
      this.#change(() => {
        // A backend that is still being asked would otherwise look that way after the next start.
        if (catalog.backends.every(({ availability }) => availability.status !== "checking")) this.#store.saveCatalog(catalog);
        return [{ type: "catalog.changed", catalog }];
      }),
    );
    this.#seed();
  }

  handle<Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>): CommandResults[Type];
  handle(command: CoreCommand): CommandResults[CoreCommand["type"]] {
    switch (command.type) {
      case "workspace.get":
        return { sequence: this.#sequence, catalog: this.#options.agent.catalog, ...this.#store.snapshot() };
      case "draft.save":
        return this.#saveDraft(command.discussionId, command.text);
      case "message.submit":
        return this.#submit({ ...command, origin: "user" });
      case "run.cancel":
        return this.#cancel(command.runId);
      case "catalog.refresh":
        this.#options.agent.refreshCatalog();
        return null;
      case "request.answer":
        return this.#answer(command.runId, command.requestId, command.decision);
      case "sidebar.resize":
        this.#store.saveSidebarWidth(command.width);
        return null;
      case "history.get": {
        const { discussionId, before } = command;
        if (!this.#store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        return { status: "loaded", page: this.#store.history(discussionId, before) };
      }
      case "usage.get": {
        const usage = this.usageOf(command.runId);
        return usage ? { status: "loaded", usage } : { status: "rejected", reason: "unknown-run" };
      }
      case "project.create":
        return this.#createProject(command);
      case "project.update": {
        const { projectId: id, name, color, agentOverride } = command;
        if (!this.#store.findProject(id)) return { status: "rejected", reason: "unknown-project" };
        const project = { id, name, color, agentOverride };
        return this.#accept(() => {
          this.#store.updateProject(project);
          return [{ type: "project.changed", project }];
        });
      }
      case "discussion.create": {
        const existing = this.#store.findDiscussion(command.discussionId);
        if (existing) return existing.homeProjectId === command.projectId ? { status: "accepted" } : { status: "rejected", reason: "id-conflict" };
        if (!this.#store.findProject(command.projectId)) return { status: "rejected", reason: "unknown-project" };
        return this.#accept(() => [this.#addDiscussion(command.discussionId, command.projectId)]);
      }
      case "discussion.rename":
        return this.#changeDiscussion(command.discussionId, ({ id }) => this.#store.renameDiscussion(id, command.title));
      case "discussion.close":
        // Work nobody can see would keep running, so it has to be stopped first.
        if (this.#store.hasLiveRun(command.discussionId)) return { status: "rejected", reason: "run-active" };
        return this.#changeDiscussion(command.discussionId, ({ id, closedAt }) => this.#store.setClosedAt(id, closedAt ?? new Date().toISOString()));
      case "discussion.reopen":
        return this.#changeDiscussion(command.discussionId, ({ id }) => this.#store.setClosedAt(id, null));
      case "discussion.link":
        if (command.projectIds.some((id) => !this.#store.findProject(id))) return { status: "rejected", reason: "unknown-project" };
        return this.#changeDiscussion(command.discussionId, ({ id, homeProjectId }) => this.#store.setLinks(id, command.projectIds.filter((projectId) => projectId !== homeProjectId)));
      case "discussion.choose-agent":
        return this.#changeDiscussion(command.discussionId, ({ id }) => this.#store.setDiscussionAgent(id, command.agent));
      case "default-agent.save":
        return this.#accept(() => {
          this.#store.saveDefaultAgent(command.agent);
          return [{ type: "default-agent.changed", defaultAgent: command.agent }];
        });
      case "decision.save": {
        const { decision } = command;
        const existing = this.#store.findDecision(decision.id);
        if (!this.#store.hasDiscussion(decision.discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        const hasSource = decision.sourceEntryId === null || this.#store.findEntry(decision.sourceEntryId)?.discussionId === decision.discussionId;
        const isMoved = existing && (existing.sourceEntryId !== decision.sourceEntryId || existing.discussionId !== decision.discussionId);
        if (!hasSource || isMoved) return { status: "rejected", reason: "unknown-source" };
        return this.#accept(() => {
          this.#store.saveDecision(decision);
          return [{ type: "decision.changed", decision }];
        });
      }
      case "comment.save":
        return this.#saveComment(command.comment);
      case "comment.remove": {
        const { discussionId, commentId } = command;
        if (!this.#store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        return this.#accept(() => (this.#store.removeComment(discussionId, commentId) ? [{ type: "comments.removed", commentIds: [commentId] }] : []));
      }
      case "brief.save":
        if (!this.#store.hasDiscussion(command.discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        this.#store.saveBrief(command.discussionId, command.brief);
        return { status: "accepted" };
    }
  }

  /** The details of one reply. */
  usageOf(runId: string): ReplyUsage | undefined {
    const [record] = this.#store.usageRecords({ runId });
    return record && describeReply(record, this.#rates);
  }

  usageTotals(scope: UsageScope): UsageTotals {
    return sumReplies(this.#store.usageRecords(scope).map((record) => describeReply(record, this.#rates)));
  }

  close() {
    this.#isClosed = true;
    for (const connection of this.#connections.values()) connection.close();
    this.#connections.clear();
    for (const timer of this.#cancelTimers.values()) clearTimeout(timer);
    this.#store.close();
  }

  /** Every new project starts with an empty discussion, so the first thought needs no second form. */
  #createProject({ projectId, discussionId, name, color, agentOverride }: Extract<CoreCommand, { type: "project.create" }>): CommandResults["project.create"] {
    const existing = this.#store.findDiscussion(discussionId);
    if (existing || this.#store.findProject(projectId)) return existing?.homeProjectId === projectId ? { status: "accepted" } : { status: "rejected", reason: "id-conflict" };
    const project = { id: projectId, name, color, agentOverride };
    return this.#accept(() => {
      this.#store.addProject(project);
      return [{ type: "project.changed", project }, this.#addDiscussion(discussionId, projectId)];
    });
  }

  #addDiscussion(id: string, homeProjectId: string): WorkspaceChange {
    const discussion: Discussion = { id, title: "New discussion", homeProjectId, linkedProjectIds: [], closedAt: null, agent: null };
    this.#store.addDiscussion(discussion, { isTitleProvisional: true });
    return { type: "discussion.changed", discussion };
  }

  #changeDiscussion(id: string, work: (discussion: Discussion) => void): ChangeResult<"unknown-discussion"> {
    const discussion = this.#store.findDiscussion(id);
    if (!discussion) return { status: "rejected", reason: "unknown-discussion" };
    return this.#accept(() => {
      work(discussion);
      return [{ type: "discussion.changed", discussion: this.#store.findDiscussion(id)! }];
    });
  }

  #accept(work: () => WorkspaceChange[]): { status: "accepted" } {
    this.#change(work);
    return { status: "accepted" };
  }

  #seed() {
    const { projects, discussions, submission, defaultAgent, history } = this.#options.scenario;
    this.#store.transaction(() => {
      projects.forEach((project, position) => this.#store.addProject(project, position));
      discussions.forEach(({ draft, ...discussion }, position) => {
        const isNew = this.#store.addDiscussion(discussion, { position });
        if (isNew && draft !== undefined) this.#store.saveDraft(discussion.id, draft);
        if (isNew && history?.discussionId === discussion.id) this.#seedHistory(discussion.id, history.turns);
      });
      if (defaultAgent && !this.#store.hasDefaultAgent()) this.#store.saveDefaultAgent(defaultAgent);
    });
    if (submission) this.#submit({ ...submission, selection: sampleSelection, origin: "scenario" });
  }

  #seedHistory(discussionId: string, turns: number) {
    for (let turn = 1; turn <= turns; turn += 1) {
      const id = `${discussionId}-turn-${turn}`;
      const run: Run = { id, discussionId, submissionId: id, status: "completed", failure: null, agent: sampleSelection, effectiveAgent: null, usage: null };
      this.#store.addRun(run, { connectionId: id, sessionId: null, origin: "scenario" });
      this.#store.setRunSource(id, "sample");
      this.#store.addEntry({ id: `${id}-request`, discussionId, runId: id, role: "user", text: `Sample question ${turn}` });
      this.#store.addEntry({ id: `${id}-reply`, discussionId, runId: id, role: "agent", text: `Sample answer ${turn}. ${"It has a few lines, like most answers do. ".repeat((turn % 4) + 1)}` });
    }
  }

  #saveDraft(discussionId: string, text: string): SaveDraftResult {
    if (!this.#store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
    this.#store.saveDraft(discussionId, text);
    return { status: "saved" };
  }

  #saveComment(comment: PassageComment): CommandResults["comment.save"] {
    const { id, discussionId, entryId, start, end, quote } = comment;
    if (!this.#store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
    const entry = this.#store.findEntry(entryId);
    const isFinishedReply = entry?.role === "agent" && entry.discussionId === discussionId && !isLive(this.#store.findRun(entry.runId)!.status);
    const existing = this.#store.findComment(id);
    // A sent message has the note as it was, so a later change would only pretend to change it.
    if (existing?.isSent) return { status: "rejected", reason: "already-sent" };
    const isMoved = existing && (existing.comment.entryId !== entryId || existing.comment.start !== start || existing.comment.end !== end || existing.comment.quote !== quote);
    if (!isFinishedReply || isMoved) return { status: "rejected", reason: "unknown-source" };
    return this.#accept(() => {
      this.#store.saveComment(comment);
      return [{ type: "comment.changed", comment: this.#store.findComment(id)!.comment }];
    });
  }

  #submit({ discussionId, submissionId, text, selection, origin, draft = { text, commentIds: [] } }: { discussionId: string; submissionId: string; text: string; selection: AgentSelection; origin: AgentRun["origin"]; draft?: SubmittedDraft }): SubmitResult {
    const discussion = this.#store.findDiscussion(discussionId);
    if (!discussion) return { status: "rejected", reason: "unknown-discussion" };

    const existing = this.#store.findRunBySubmission(submissionId);
    if (existing) {
      const isSame = existing.discussionId === discussionId && this.#store.findEntry(`${existing.id}-request`)?.text === text;
      return isSame ? { status: "accepted", runId: existing.id, duplicate: true } : { status: "rejected", reason: "submission-conflict" };
    }
    if (discussion.closedAt !== null) return { status: "rejected", reason: "discussion-closed" };
    if (this.#store.hasLiveRun(discussionId)) return { status: "rejected", reason: "run-active" };
    // A window can be behind, so the choice is checked again against what the backends offer now.
    const problem = origin === "user" ? findSelectionProblem(this.#options.agent.catalog, selection) : undefined;
    if (problem) return { status: "rejected", reason: problem };

    const runId = runIdFor(submissionId);
    const previous = this.#store.latestSession(discussionId);
    // Another backend has answered since then, so an older session would miss a part of the discussion.
    const canContinue = previous?.backendId === selection.backendId && previous.providerSessionId !== null;
    const session = canContinue ? { id: previous.id, providerSessionId: previous.providerSessionId } : { id: randomUUID(), providerSessionId: null };
    const context = canContinue ? null : buildDiscussionHandoff({ discussionId, ...this.#store.handoffRecords(discussionId) });
    if (context?.status === "decisions-exceed-budget") {
      this.#options.record("handoff.refused", { discussionId, reason: context.status });
      return { status: "rejected", reason: "decisions-too-long", characters: context.requiredCharacters, limit: context.availableCharacters };
    }
    const isNews = context !== null && context.decisions.length + context.messages.length + context.omitted.messages > 0;
    const prompt = isNews ? `${renderDiscussionHandoff(context)}\n\n${text}` : text;

    const run: Run = { id: runId, discussionId, submissionId, status: "streaming", failure: null, agent: selection, effectiveAgent: null, usage: null };
    const connectionId = randomUUID();
    this.#change(() => {
      if (!canContinue) this.#store.addSession(session.id, discussionId, selection.backendId);
      this.#store.addRun(run, { connectionId, sessionId: session.id, origin });
      const request = { id: `${runId}-request`, discussionId, runId, role: "user" as const, text };
      this.#store.addEntry(request);
      this.#store.clearSubmittedDraft(discussionId, draft.text);
      const commentIds = this.#store.markCommentsSent(discussionId, draft.commentIds, runId);
      const isFirst = this.#store.hasProvisionalTitle(discussionId);
      if (isFirst) this.#store.renameDiscussion(discussionId, titleFrom(text));
      return [
        ...(isFirst ? [{ type: "discussion.changed" as const, discussion: this.#store.findDiscussion(discussionId)! }] : []),
        { type: "run.changed", run },
        { type: "entry.added", entry: request },
        ...(commentIds.length > 0 ? [{ type: "comments.removed" as const, commentIds }] : []),
      ];
    });
    this.#tallies.set(runId, { startedAt: Date.now(), eventCount: 0, duplicateCount: 0, bytesWritten: 0 });
    this.#options.record("run.started", { discussionId, agentRunId: runId });

    try {
      const connection = this.#options.agent.connect({ runId, discussionId, submissionId, prompt, origin, selection, session, handoff: null }, (message) => this.#receive(runId, connectionId, message));
      this.#connections.set(runId, connection);
      this.#store.setRunSource(runId, connection.source ?? "sample");
      if (connection.source === "live") void this.#refreshRates();
    } catch {
      this.#finish(run, "failed", { failure: "start-failed" });
    }
    return { status: "accepted", runId, duplicate: false };
  }

  /** Never holds up a run. Without a network, the last known prices stay in use. */
  async #refreshRates() {
    const { downloadPrices, record } = this.#options;
    if (!downloadPrices || Date.now() < this.#nextDownload) return;
    this.#nextDownload = Date.now() + hour;
    try {
      const text = await downloadPrices();
      if (this.#isClosed) return;
      const rates = updateRates(text, this.#rates);
      this.#store.saveRates(rates);
      this.#rates = rates;
      this.#nextDownload = Date.now() + day;
      record("rates.refreshed");
    } catch {
      record("rates.refresh-failed");
    }
  }

  #cancel(runId: string): CancelResult {
    const run = this.#store.findRun(runId);
    if (!run) return { status: "rejected", reason: "unknown-run" };
    const connection = this.#connections.get(runId);
    if (!isLive(run.status) || !connection) return { status: "rejected", reason: "already-finished" };
    if (run.status === "stopping") return { status: "accepted" };

    this.#change(() => [...this.#expireRequests(runId), this.#setRunStatus(runId, "stopping")]);
    const timer = setTimeout(() => this.#finish(run, "cancelled", { reason: "stop-timeout" }), this.#options.cancelTimeout ?? 5000);
    this.#cancelTimers.set(runId, timer);
    connection.cancel();
    return { status: "accepted" };
  }

  #answer(runId: string, requestId: string, decision: Decision): AnswerResult {
    const request = this.#store.findRequest(requestId);
    if (!request || request.runId !== runId) return { status: "rejected", reason: "unknown-request" };

    const connection = this.#connections.get(runId);
    if (request.status !== "pending" || !connection) {
      const reason = request.status === "expired" || request.status === "pending" ? "expired" : "already-answered";
      this.#options.record("request.answer-rejected", { discussionId: request.discussionId, agentRunId: runId, reason });
      return { status: "rejected", reason };
    }

    const status = decision === "allow" ? "allowed" : "denied";
    this.#change(() => {
      const change = this.#setRequestStatus(request, status);
      return this.#store.pendingRequests(runId).length > 0 ? [change] : [change, this.#setRunStatus(runId, "streaming")];
    });
    this.#options.record("request.answered", { discussionId: request.discussionId, agentRunId: runId });
    connection.answer(requestId, decision);
    return { status: "accepted" };
  }

  #receive(runId: string, connectionId: string, message: AgentMessage) {
    const run = this.#store.findRun(runId);
    if (!run) return;
    const { discussionId } = run;
    const diagnostic = { discussionId, agentRunId: runId, ...("sequence" in message && { sequence: message.sequence }) };

    if (run.connectionId !== connectionId || !this.#connections.has(runId)) {
      this.#options.record("agent.event-ignored", { ...diagnostic, reason: "stale-connection" });
      return;
    }
    if (message.type === "disconnected") {
      this.#finish(run, "interrupted", { reason: "agent-disconnected" });
      return;
    }
    const tally = this.#tallies.get(runId);
    if (message.sequence <= run.lastSequence) {
      if (tally) tally.duplicateCount += 1;
      this.#options.record("agent.event-ignored", { ...diagnostic, reason: "duplicate" });
      return;
    }
    if (message.sequence !== run.lastSequence + 1) {
      this.#finish(run, "interrupted", { reason: "missing-event" });
      return;
    }
    if (tally) tally.eventCount += 1;

    this.#options.record(`agent.${message.type}`, { ...diagnostic, ...(message.type === "failed" && { reason: message.code }) });
    if (message.type === "completed" || message.type === "cancelled") {
      this.#keepProvenSession(run, message);
      this.#finish(run, message.type, { sequence: message.sequence });
      return;
    }
    if (message.type === "failed") {
      this.#finish(run, "failed", { failure: message.code, sequence: message.sequence });
      return;
    }

    this.#change(() => {
      this.#store.setLastSequence(runId, message.sequence);
      this.#keepProvenSession(run, message);
      switch (message.type) {
        case "session":
          if (!message.effective) return [];
          this.#store.setEffectiveAgent(runId, { backendId: run.agent.backendId, ...message.effective });
          return [this.#runChanged(runId)];
        case "activity":
        case "native":
          return [];
        case "usage":
          this.#store.setRunUsage(runId, message.usage, run.source === "live" && message.usage.models ? pickRates(this.#rates, run.agent.backendId, message.usage.models.map(({ modelId }) => modelId)) : null);
          return [this.#runChanged(runId)];
        case "text": {
          const text = storableText(message.text);
          if (tally) {
            tally.bytesWritten += Buffer.byteLength(text);
            tally.firstTextMs ??= Date.now() - tally.startedAt;
          }
          return [this.#addReplyText(runId, discussionId, text)];
        }
        case "permission": {
          // An agent that is stopping gets no more answers.
          const status = run.status === "stopping" ? "expired" : "pending";
          const request: PermissionRequest = { id: message.requestId, runId, discussionId, title: storableText(message.title), detail: storableText(message.detail), status };
          this.#store.addRequest(request);
          return [{ type: "request.changed", request }, ...(status === "pending" ? [this.#setRunStatus(runId, "waiting")] : [])];
        }
        case "request-expired": {
          const request = this.#store.findRequest(message.requestId);
          if (request?.runId !== runId || request.status !== "pending") return [];
          const change = this.#setRequestStatus(request, "expired");
          return this.#store.pendingRequests(runId).length > 0 ? [change] : [change, this.#setRunStatus(runId, "streaming")];
        }
      }
    });
  }

  /**
   * A session that failed or was stopped before its prompt arrived never got the handoff. Continuing it would lose the discussion,
   * so its ID is only saved once the agent has done something with the prompt. Until then, the next message starts over with a handoff.
   */
  #keepProvenSession({ id: runId, sessionId }: StoredRun, message: AgentMessage) {
    if (sessionId === null) return;
    if (message.type === "session") {
      if (this.#store.hasProviderSession(sessionId)) this.#store.setProviderSession(sessionId, message.providerSessionId);
      else this.#unprovenSessions.set(runId, message.providerSessionId);
    } else if (provesDelivery.has(message.type) && this.#unprovenSessions.has(runId)) {
      this.#store.setProviderSession(sessionId, this.#unprovenSessions.get(runId)!);
      this.#unprovenSessions.delete(runId);
    }
  }

  /** The only way a run ends. Whatever is still open around it ends with it. */
  #finish(run: Run, status: FinalStatus, { reason, failure, sequence }: { reason?: "app-stopped" | "agent-disconnected" | "missing-event" | "stop-timeout"; failure?: RunFailure; sequence?: number }) {
    this.#change(() => {
      if (sequence !== undefined) this.#store.setLastSequence(run.id, sequence);
      this.#store.finishEntry(`${run.id}-reply`);
      // The next message then starts a new session, instead of failing on the lost one again.
      const session = failure === "session-lost" ? this.#store.latestSession(run.discussionId) : undefined;
      if (session) this.#store.setProviderSession(session.id, null);
      return [...this.#expireRequests(run.id), this.#setRunStatus(run.id, status, failure)];
    });
    this.#connections.get(run.id)?.close();
    this.#connections.delete(run.id);
    this.#unprovenSessions.delete(run.id);
    clearTimeout(this.#cancelTimers.get(run.id));
    this.#cancelTimers.delete(run.id);

    const { startedAt, ...counts } = this.#tallies.get(run.id) ?? {};
    this.#tallies.delete(run.id);
    this.#options.record(`run.${status}`, {
      discussionId: run.discussionId,
      agentRunId: run.id,
      ...counts,
      ...(startedAt !== undefined && { durationMs: Date.now() - startedAt }),
      ...((failure ?? reason) !== undefined && { reason: (failure ?? reason)! }),
    });
  }

  #expireRequests(runId: string) {
    return this.#store.pendingRequests(runId).map((request) => this.#setRequestStatus(request, "expired"));
  }

  #addReplyText(runId: string, discussionId: string, text: string): WorkspaceChange {
    const id = `${runId}-reply`;
    if (this.#store.findEntry(id)) {
      this.#store.appendToEntry(id, text);
      return { type: "entry.appended", entryId: id, discussionId, text };
    }
    const entry = { id, discussionId, runId, role: "agent" as const, text };
    this.#store.addEntry(entry);
    return { type: "entry.added", entry };
  }

  #setRunStatus(runId: string, status: Run["status"], failure?: RunFailure): WorkspaceChange {
    this.#store.setRunStatus(runId, status, failure);
    return this.#runChanged(runId);
  }

  #runChanged(runId: string): WorkspaceChange {
    const { id, discussionId, submissionId, status, failure, agent, effectiveAgent, usage } = this.#store.findRun(runId)!;
    return { type: "run.changed", run: { id, discussionId, submissionId, status, failure, agent, effectiveAgent, usage } };
  }

  #setRequestStatus(request: PermissionRequest, status: PermissionRequest["status"]): WorkspaceChange {
    this.#store.setRequestStatus(request.id, status);
    return { type: "request.changed", request: { ...request, status } };
  }

  #change(work: () => WorkspaceChange[]) {
    for (const change of this.#store.transaction(work)) this.#options.onEvent({ ...change, sequence: ++this.#sequence });
  }
}
