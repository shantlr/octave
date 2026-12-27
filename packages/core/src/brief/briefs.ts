import { isDeepStrictEqual } from "node:util";
import { briefDesign, briefSections, currentEvidence, findSelectionProblem, includedDecisions, renderBrief, type AgentSelection, type Brief, type BriefCommand, type BriefDraft, type BriefResults, type BriefRevision, type BriefSection, type DraftFailure, type DraftProblem, type RunUsage, type WorkspaceChange } from "@octave/contracts";
import type { AgentConnection, AgentConnector, AgentMessage } from "../agent.ts";
import type { Designs } from "../designs/designs.ts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import type { RunRates } from "../pricing/rates.ts";
import type { Store } from "../store.ts";
import { buildDraftInput, renderDraftPrompt, type BuiltInput } from "./input.ts";
import { maxReplyLength, readProposal } from "./proposal.ts";
import type { BriefStore } from "./store.ts";

interface BriefsOptions {
  store: Store;
  designs: Designs;
  agent: AgentConnector;
  record: RecordDiagnostic;
  /** Saves everything `work` does together, and then tells the windows. */
  change: (work: () => WorkspaceChange[]) => void;
  /** The current prices of these models. */
  ratesFor: (backendId: string, usage: RunUsage) => RunRates | null;
  /** A request really goes to a provider. */
  onLive: () => void;
  /** Milliseconds an agent has to confirm a stop before its connection is closed. */
  cancelTimeout: number;
}

/** A request while its connection is open. */
interface LiveDraft {
  id: string;
  discussionId: string;
  research: boolean;
  researchIncomplete?: boolean;
  isLive: boolean;
  connection: AgentConnection | undefined;
  lastSequence: number;
  reply: string;
  /** Why Octave stops it by itself. */
  problem: "used-tool" | "unreadable-reply" | undefined;
  timer: NodeJS.Timeout | undefined;
  startedAt: number;
}

/** Briefs, the drafts of them that agents suggest, and the approved ones. A request here is apart from the runs, sessions and messages of its discussion. */
export class Briefs {
  readonly #options: BriefsOptions;
  readonly #briefs: BriefStore;
  /** By request. */
  readonly #live = new Map<string, LiveDraft>();

  constructor(options: BriefsOptions) {
    this.#options = options;
    this.#briefs = options.store.briefs;
    // Whatever was on its way when Octave ended is lost. Asking again could cost twice, so that is up to the user.
    for (const { id, discussionId } of this.#briefs.liveDrafts()) {
      this.#briefs.setStatus(id, "failed", "app-stopped");
      options.record("brief.failed", { discussionId, agentRunId: id, reason: "app-stopped" });
    }
  }

  /** A request is on its way, in whatever discussion. */
  get isAnyDrafting() {
    return this.#live.size > 0;
  }

  handle(command: BriefCommand): BriefResults[BriefCommand["type"]] {
    const { store } = this.#options;
    switch (command.type) {
      case "brief.save":
        if (!store.hasDiscussion(command.discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        if (!this.#mayKeepDesign(command.discussionId, command.brief)) return { status: "rejected", reason: "unknown-design" };
        this.#briefs.save(command.discussionId, command.brief);
        return { status: "accepted" };
      case "brief.inspect": {
        const { discussionId, selection } = command;
        if (!store.hasDiscussion(discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        const built = this.#read(discussionId, command);
        return { status: "loaded", input: built.input, problem: this.#problemWith(selection, built) };
      }
      case "brief.draft":
        return this.#start(command);
      case "brief.cancel-draft":
        return this.#cancel(command.draftId);
      case "brief.choose": {
        const { draftId, section, choice, brief } = command;
        const draft = this.#briefs.findDraft(draftId);
        if (!draft) return { status: "rejected", reason: "unknown-draft" };
        if (!draft.proposal?.[section].length) return { status: "rejected", reason: "not-offered" };
        if (!this.#mayKeepDesign(draft.discussionId, brief)) return { status: "rejected", reason: "unknown-design" };
        this.#options.change(() => {
          const { [section]: _, ...others } = draft.choices;
          this.#briefs.save(draft.discussionId, brief);
          this.#briefs.setChoices(draftId, choice === null ? others : { ...others, [section]: choice });
          return [this.#changed(draftId)];
        });
        return { status: "accepted" };
      }
      case "brief.approve":
        return this.#approve(command);
      case "brief.bundle":
        return this.#bundle(command.revisionId);
    }
  }

  isDrafting(discussionId: string) {
    return [...this.#live.values()].some((live) => live.discussionId === discussionId);
  }

  close() {
    for (const live of [...this.#live.values()]) this.#close(live);
  }

  /** Without a design as well. A window only names one, so whether it belongs here is decided here. */
  #hasOwnDesign(discussionId: string, { artifacts }: Pick<Brief, "artifacts">) {
    const designs = artifacts.filter(({ kind }) => kind === "design");
    return designs.length <= 1 && designs.every((design) => this.#options.designs.mayJoin(discussionId, design));
  }

  /** A design that was lost after it joined must not hold up the words around it. Only an approval needs it. */
  #mayKeepDesign(discussionId: string, brief: Brief) {
    if (this.#hasOwnDesign(discussionId, brief)) return true;
    const saved = this.#briefs.find(discussionId)?.artifacts.filter(({ kind }) => kind === "design") ?? [];
    return saved.length > 0 && isDeepStrictEqual(saved, brief.artifacts.filter(({ kind }) => kind === "design"));
  }

  #bundle(revisionId: string): BriefResults["brief.bundle"] {
    const brief = this.#briefs.findRevision(revisionId);
    if (!brief) return { status: "rejected", reason: "unknown-brief" };
    const reference = briefDesign(brief);
    if (!reference) return { status: "loaded", bundle: { brief, design: null } };
    const design = this.#hasOwnDesign(brief.discussionId, brief) ? this.#options.designs.find(reference.revision!) : undefined;
    return design ? { status: "loaded", bundle: { brief, design } } : { status: "rejected", reason: "missing-design" };
  }

  #read(discussionId: string, { excludedDecisionIds, includedNoteIds }: Pick<Brief, "excludedDecisionIds" | "includedNoteIds">) {
    const { decisions } = this.#options.store.handoffRecords(discussionId);
    return buildDraftInput({ discussionId, decisions, messages: this.#briefs.messages(discussionId), notes: this.#briefs.notes(discussionId, includedNoteIds), excludedDecisionIds });
  }

  #canResearch(backendId: string) {
    const { agent } = this.#options;
    return !!agent.connectDraft && agent.canResearchDraft?.(backendId) === true;
  }

  #problemWith(selection: AgentSelection | null, { input, overflow }: BuiltInput): DraftProblem | null {
    const { agent } = this.#options;
    if (overflow) return { reason: "too-long", ...overflow };
    if (input.sources.length === 0) return { reason: "nothing-to-read" };
    if (!selection) return { reason: "no-agent" };
    // Said first, because signing in or another model would not help.
    const isKnown = agent.catalog.backends.some(({ id }) => id === selection.backendId);
    if (isKnown && !this.#canResearch(selection.backendId) && !(agent.connectIsolated && agent.canIsolate?.(selection.backendId))) return { reason: "drafting-unsupported" };
    const reason = findSelectionProblem(agent.catalog, selection);
    return reason ? { reason } : null;
  }

  #start({ discussionId, draftId, selection, brief }: Extract<BriefCommand, { type: "brief.draft" }>): BriefResults["brief.draft"] {
    const { store, agent, record, change } = this.#options;
    if (!store.hasDiscussion(discussionId)) return { status: "rejected", problem: { reason: "unknown-discussion" } };
    const existing = this.#briefs.findDraft(draftId);
    if (existing) return existing.discussionId === discussionId ? { status: "accepted", duplicate: true } : { status: "rejected", problem: { reason: "id-conflict" } };
    if (!this.#mayKeepDesign(discussionId, brief)) return { status: "rejected", problem: { reason: "unknown-design" } };
    if (this.isDrafting(discussionId)) return { status: "rejected", problem: { reason: "draft-active" } };
    const built = this.#read(discussionId, brief);
    const problem = this.#problemWith(selection, built);
    if (problem) return { status: "rejected", problem };

    const { input } = built;
    const base = Object.fromEntries(briefSections.map((section) => [section, brief[section]])) as Record<BriefSection, string>;
    const research = this.#canResearch(selection.backendId);
    const live: LiveDraft = { research, id: draftId, discussionId, isLive: false, connection: undefined, lastSequence: 0, reply: "", problem: undefined, timer: undefined, startedAt: Date.now() };
    change(() => {
      this.#briefs.save(discussionId, brief);
      this.#briefs.addDraft({ id: draftId, discussionId, status: "running", failure: null, agent: selection, effectiveAgent: null, usage: null, input, base, proposal: null, droppedItems: 0, choices: {}, startedAt: new Date().toISOString() });
      return [this.#changed(draftId)];
    });
    this.#live.set(draftId, live);
    record("brief.started", { discussionId, agentRunId: draftId, backendId: selection.backendId });
    try {
      const request = { runId: draftId, discussionId, submissionId: draftId, prompt: renderDraftPrompt(input, research), origin: "user" as const, selection, session: { id: draftId, providerSessionId: null }, handoff: null };
      const receive = (message: AgentMessage) => this.#receive(live, message);
      live.connection = research
        ? agent.connectDraft!({ ...request, researchRoots: store.researchRoots(discussionId) }, receive)
        : agent.connectIsolated!(request, receive);
      const source = live.connection.source ?? "sample";
      live.isLive = source === "live";
      this.#briefs.setSource(draftId, source);
      if (live.isLive) this.#options.onLive();
    } catch {
      this.#finish(live, "failed", "start-failed");
    }
    return { status: "accepted", duplicate: false };
  }

  #cancel(draftId: string): BriefResults["brief.cancel-draft"] {
    const live = this.#live.get(draftId);
    if (!live) return { status: "rejected", reason: this.#briefs.findDraft(draftId) ? "already-finished" : "unknown-draft" };
    if (this.#briefs.findDraft(draftId)!.status === "running") {
      this.#options.change(() => {
        this.#briefs.setStatus(draftId, "stopping");
        return [this.#changed(draftId)];
      });
      this.#stop(live);
    }
    return { status: "accepted" };
  }

  /** Waits for the end that the agent reports, because its usage comes with it. */
  #stop(live: LiveDraft) {
    if (live.timer) return;
    live.timer = setTimeout(() => this.#end(live), this.#options.cancelTimeout);
    live.connection?.cancel();
  }

  #receive(live: LiveDraft, message: AgentMessage) {
    if (!this.#live.has(live.id)) return;
    if (message.type === "disconnected") return live.timer ? this.#end(live) : this.#finish(live, "failed", "disconnected");
    if (message.sequence <= live.lastSequence) return;
    // Without a part of the reply, the rest can still look like a brief.
    if (message.sequence !== live.lastSequence + 1) return this.#finish(live, "failed", "disconnected");
    live.lastSequence = message.sequence;

    switch (message.type) {
      case "session": {
        const { effective } = message;
        if (!effective) return;
        return this.#options.change(() => {
          this.#briefs.setEffectiveAgent(live.id, { backendId: this.#briefs.findDraft(live.id)!.agent.backendId, ...effective });
          return [this.#changed(live.id)];
        });
      }
      case "usage":
        return this.#options.change(() => {
          const { backendId } = this.#briefs.findDraft(live.id)!.agent;
          this.#briefs.setUsage(live.id, message.usage, live.isLive ? this.#options.ratesFor(backendId, message.usage) : null);
          return [this.#changed(live.id)];
        });
      case "text":
        // Research can produce a progress message before the final JSON.
        if (live.research && message.startsMessage) live.reply = "";
        live.reply += message.text;
        if (live.reply.length > maxReplyLength) this.#abort(live, "unreadable-reply");
        return;
      // A draft never grants additional permissions.
      case "permission":
        live.connection?.answer(message.requestId, "deny");
        return this.#abort(live, "used-tool");
      case "activity":
        if (live.research) {
          if (message.status === "failed") live.researchIncomplete = true;
          return;
        }
        return this.#abort(live, "used-tool");
      case "completed":
        if (live.timer) return this.#end(live);
        return this.#complete(live);
      case "cancelled":
        return this.#end(live);
      case "failed":
        return live.timer ? this.#end(live) : this.#finish(live, "failed", message.code);
      case "native":
      case "request-expired":
        return;
    }
  }

  #abort(live: LiveDraft, problem: NonNullable<LiveDraft["problem"]>) {
    live.problem ??= problem;
    this.#stop(live);
  }

  /** The end of a request that was stopped, by the user or by Octave. */
  #end(live: LiveDraft) {
    if (live.problem) this.#finish(live, "failed", live.problem);
    else this.#finish(live, "cancelled", null);
  }

  #complete(live: LiveDraft) {
    const read = readProposal(live.reply, this.#briefs.findDraft(live.id)!.input);
    if (read.status === "failed") return this.#finish(live, "failed", read.failure, { detail: read.detail });
    this.#finish(live, "completed", null, { save: () => this.#briefs.setProposal(live.id, read.proposal, read.droppedItems, !!live.researchIncomplete) });
  }

  #finish(live: LiveDraft, status: "completed" | "cancelled" | "failed", failure: DraftFailure | null, { save, detail }: { save?: () => void; detail?: string } = {}) {
    this.#close(live);
    this.#options.change(() => {
      save?.();
      this.#briefs.setStatus(live.id, status, failure);
      return [this.#changed(live.id)];
    });
    const reason = detail ?? failure;
    this.#options.record(`brief.${status}`, { discussionId: live.discussionId, agentRunId: live.id, durationMs: Date.now() - live.startedAt, eventCount: live.lastSequence, ...(reason && { reason }) });
  }

  #close(live: LiveDraft) {
    this.#live.delete(live.id);
    clearTimeout(live.timer);
    live.connection?.close();
  }

  #approve({ discussionId, revisionId, brief, markdown }: Extract<BriefCommand, { type: "brief.approve" }>): BriefResults["brief.approve"] {
    const { store, change, record } = this.#options;
    const discussion = store.findDiscussion(discussionId);
    if (!discussion) return { status: "rejected", reason: "unknown-discussion" };
    const existing = this.#briefs.findRevision(revisionId);
    if (existing) return existing.discussionId === discussionId && existing.markdown === markdown ? { status: "accepted" } : { status: "rejected", reason: "id-conflict" };
    if (brief.goal.trim() === "") return { status: "rejected", reason: "goal-missing" };
    if (!this.#hasOwnDesign(discussionId, brief)) return { status: "rejected", reason: "unknown-design" };
    const { decisions } = store.handoffRecords(discussionId);
    // The user approves what is on screen. A window that is behind would approve something else.
    if (renderBrief({ discussion, projects: store.projects(), decisions, brief }) !== markdown) return { status: "rejected", reason: "out-of-date" };
    change(() => {
      const revision: BriefRevision = {
        id: revisionId,
        discussionId,
        number: this.#briefs.nextNumber(discussionId),
        title: discussion.title,
        markdown,
        evidence: currentEvidence(brief),
        decisions: includedDecisions({ discussion, decisions, brief }).map(({ id, sourceEntryId }) => ({ decisionId: id, sourceEntryId })),
        artifacts: brief.artifacts,
        approvedAt: new Date().toISOString(),
      };
      this.#briefs.save(discussionId, brief);
      // Studio can replace a page in place without changing its revision ID.
      const design = briefDesign(brief);
      this.#briefs.addRevision(revision, design ? store.designs.html(design.revision!)! : null);
      return [{ type: "brief.approved", revision }];
    });
    record("brief.approved", { discussionId });
    return { status: "accepted" };
  }

  #changed(draftId: string): WorkspaceChange {
    return { type: "brief.draft-changed", draft: this.#briefs.findDraft(draftId) as BriefDraft };
  }
}
