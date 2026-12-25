import { randomUUID } from "node:crypto";
import { storableText, type AnswerResult, type CommandResults, type CoreCommand, type Decision, type PermissionRequest, type Run, type SaveDraftResult, type SubmitResult, type WorkspaceChange, type WorkspaceEvent } from "@octave/contracts";
import type { AgentConnection, AgentConnector, AgentMessage } from "./agent.ts";
import type { Record as RecordDiagnostic } from "./diagnostics.ts";
import { runIdFor } from "./ids.ts";
import type { Scenario } from "./scenarios.ts";
import { Store } from "./store.ts";

export interface CoreOptions {
  databasePath: string;
  scenario: Scenario;
  agent: AgentConnector;
  record: RecordDiagnostic;
  onEvent: (event: WorkspaceEvent) => void;
}

/** Owns one profile. Every change is saved before anyone hears about it. */
export class Core {
  readonly #options: CoreOptions;
  readonly #store: Store;
  readonly #connections = new Map<string, AgentConnection>();
  #sequence = 0;

  constructor(options: CoreOptions) {
    this.#options = options;
    this.#store = new Store(options.databasePath);
    // Runs without a connection come from an app that quit or crashed. Sending them again could repeat work.
    for (const run of this.#store.liveRuns()) this.#interrupt(run, "app-stopped");
    this.#seed();
  }

  handle<Type extends CoreCommand["type"]>(command: Extract<CoreCommand, { type: Type }>): CommandResults[Type];
  handle(command: CoreCommand): CommandResults[CoreCommand["type"]] {
    switch (command.type) {
      case "workspace.get":
        return { sequence: this.#sequence, ...this.#store.snapshot() };
      case "draft.save":
        return this.#saveDraft(command.discussionId, command.text);
      case "message.submit":
        return this.#submit(command.discussionId, command.submissionId, command.text);
      case "request.answer":
        return this.#answer(command.runId, command.requestId, command.decision);
      case "sidebar.resize":
        this.#store.saveSidebarWidth(command.width);
        return null;
    }
  }

  close() {
    for (const connection of this.#connections.values()) connection.close();
    this.#connections.clear();
    this.#store.close();
  }

  #seed() {
    const { projects, discussions, submission } = this.#options.scenario;
    this.#store.transaction(() => {
      projects.forEach((project, position) => this.#store.addProject(project, position));
      discussions.forEach(({ draft, ...discussion }, position) => {
        const isNew = this.#store.addDiscussion(discussion, position);
        if (isNew && draft !== undefined) this.#store.saveDraft(discussion.id, draft);
      });
    });
    if (submission) this.#submit(submission.discussionId, submission.submissionId, submission.text);
  }

  #saveDraft(discussionId: string, text: string): SaveDraftResult {
    if (!this.#store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
    this.#store.saveDraft(discussionId, text);
    return { status: "saved" };
  }

  #submit(discussionId: string, submissionId: string, text: string): SubmitResult {
    if (!this.#store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };

    const existing = this.#store.findRunBySubmission(submissionId);
    if (existing) {
      const isSame = existing.discussionId === discussionId && this.#store.findEntry(`${existing.id}-request`)?.text === text;
      return isSame ? { status: "accepted", runId: existing.id, duplicate: true } : { status: "rejected", reason: "submission-conflict" };
    }
    if (this.#store.findLiveRun(discussionId)) return { status: "rejected", reason: "run-active" };

    const runId = runIdFor(submissionId);

    const run: Run = { id: runId, discussionId, submissionId, status: "streaming" };
    const connectionId = randomUUID();
    this.#change(() => {
      this.#store.addRun(run, connectionId);
      const request = { id: `${runId}-request`, discussionId, runId, role: "user" as const, text };
      this.#store.addEntry(request);
      this.#store.clearSubmittedDraft(discussionId, text);
      return [
        { type: "run.changed", run },
        { type: "entry.added", entry: request },
      ];
    });
    this.#options.record("run.started", { discussionId, agentRunId: runId });

    try {
      const connection = this.#options.agent.connect({ runId, submissionId, prompt: text }, (message) => this.#receive(runId, connectionId, message));
      this.#connections.set(runId, connection);
    } catch {
      this.#interrupt(run, "connect-failed");
    }
    return { status: "accepted", runId, duplicate: false };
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
    this.#change(() => [this.#setRequestStatus(request, status), this.#setRunStatus(runId, "streaming")]);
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
      this.#interrupt(run, "agent-disconnected");
      return;
    }
    if (message.sequence <= run.lastSequence) {
      this.#options.record("agent.event-ignored", { ...diagnostic, reason: "duplicate" });
      return;
    }
    if (message.sequence !== run.lastSequence + 1) {
      this.#interrupt(run, "missing-event");
      return;
    }

    this.#change(() => {
      this.#store.setLastSequence(runId, message.sequence);
      switch (message.type) {
        case "text":
          return [this.#addReplyText(runId, discussionId, storableText(message.text))];
        case "permission": {
          const request: PermissionRequest = {
            id: message.requestId,
            runId,
            discussionId,
            title: storableText(message.title),
            detail: storableText(message.detail),
            status: "pending",
          };
          this.#store.addRequest(request);
          return [{ type: "request.changed", request }, this.#setRunStatus(runId, "waiting")];
        }
        case "completed":
          return [this.#setRunStatus(runId, "completed")];
      }
    });
    this.#options.record(`agent.${message.type}`, diagnostic);

    if (message.type === "completed") this.#disconnect(runId);
  }

  #interrupt(run: Run, reason: "app-stopped" | "agent-disconnected" | "missing-event" | "connect-failed") {
    this.#change(() => [
      ...this.#store.pendingRequests(run.id).map((request) => this.#setRequestStatus(request, "expired")),
      this.#setRunStatus(run.id, "interrupted"),
    ]);
    this.#disconnect(run.id);
    this.#options.record("run.interrupted", { discussionId: run.discussionId, agentRunId: run.id, reason });
  }

  #disconnect(runId: string) {
    this.#connections.get(runId)?.close();
    this.#connections.delete(runId);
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

  #setRunStatus(runId: string, status: Run["status"]): WorkspaceChange {
    this.#store.setRunStatus(runId, status);
    const { id, discussionId, submissionId } = this.#store.findRun(runId)!;
    return { type: "run.changed", run: { id, discussionId, submissionId, status } };
  }

  #setRequestStatus(request: PermissionRequest, status: PermissionRequest["status"]): WorkspaceChange {
    this.#store.setRequestStatus(request.id, status);
    return { type: "request.changed", request: { ...request, status } };
  }

  #change(work: () => WorkspaceChange[]) {
    for (const change of this.#store.transaction(work)) this.#options.onEvent({ ...change, sequence: ++this.#sequence });
  }
}
