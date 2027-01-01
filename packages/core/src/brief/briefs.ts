import { preparePlan } from "./planning.ts";
import { experimentProblem, parsePlan, designFlows, planRows, type Plan } from "@octave/contracts";
import { adoptFeature } from "../features/features.ts";
import { mergeBrief } from "./merge.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { briefDesign, briefDesigns, briefSections, currentEvidence, documentText, emptyBrief, findSelectionProblem, includedDecisions, readDocument, renderBrief, storableText, type AgentCatalog, type AgentSelection, type Brief, type BriefCommand, type BriefDraft, type BriefResults, type BriefRevision, type BriefSection, type DraftFailure, type DraftProblem, type RunUsage, type WorkspaceChange } from "@octave/contracts";
import type { AgentConnection, AgentConnector, AgentMessage } from "../agent.ts";
import type { Designs } from "../designs/designs.ts";
import { readyMockup } from "../implementations/mockup.ts";
import { brainstormPath, openBrainstorm } from "../designs/workspace.ts";
import type { Record as RecordDiagnostic } from "../diagnostics.ts";
import type { RunRates } from "../pricing/rates.ts";
import type { Store } from "../store.ts";
import { readBriefFile, writeBriefFile } from "./file.ts";
import { buildDraftInput, renderDraftPrompt, type BuiltInput } from "./input.ts";
import { maxReplyLength, readProposal } from "./proposal.ts";
import type { BriefStore } from "./store.ts";

/** The file has the whole text. A longer edit is only mentioned. */
const maxEditLength = 4000;

interface BriefsOptions {
  store: Store;
  designs: Designs;
  /** Holds the workspaces with the brief files. Without it, briefs are only in the database. */
  projectsFolder: string | undefined;
  /** The run whose agent can write to the workspace of a discussion now. */
  liveRunId: (discussionId: string) => string | null;
  agent: AgentConnector;
  catalog: () => AgentCatalog;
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
  }

  /** Once after the start. */
  recover() {
    const { record } = this.#options;
    // Whatever was on its way when Octave ended is lost. Asking again could cost twice, so that is up to the user.
    for (const { id, discussionId } of this.#briefs.liveDrafts()) {
      this.#briefs.setStatus(id, "failed", "app-stopped");
      record("brief.failed", { discussionId, agentRunId: id, reason: "app-stopped" });
    }
  }

  /** A request is on its way, in whatever discussion. */
  get isAnyDrafting() {
    return this.#live.size > 0;
  }

  /** Returns why the plan was not saved, in words for the agent. */
  savePlan(id: string, plan: Plan, version: number, runId: string | null): string | null {
    try {
      plan = parsePlan(plan);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    this.syncFile(id);
    const saved = this.#briefs.find(id) ?? emptyBrief;
    if (version !== saved.agentVersion) return `The version ${version} is outdated. The current version is ${saved.agentVersion}. Read again and apply your change to the current plan.`;
    const problem = preparePlan(this.#options.store, id, plan, runId === null);
    if (problem !== null) return problem;
    const brief = { ...saved, plan, agentVersion: version + 1 };
    this.#options.change(() => {
      this.#briefs.save(id, brief);
      const text = (value: Brief) => value.plan?.outcomes.map(n => n.title + "\n" + n.document).join("\n\n") ?? documentText(value);
      return [{ type: "brief.changed", update: this.#addUpdate(id, runId, runId ? "agent" : "user", text(saved), text(brief)), brief }, ...adoptFeature(this.#options.store, id)];
    });
    return null;
  }

  handle(command: BriefCommand): BriefResults[BriefCommand["type"]] {
    const { store } = this.#options;
    switch (command.type) {
      case "brief.save":
        if (!store.hasDiscussion(command.discussionId)) return { status: "rejected", reason: "unknown-discussion" };
        if (command.brief.plan) return this.savePlan(command.discussionId, command.brief.plan, command.brief.agentVersion, null) === null ? { status: "accepted" } : { status: "rejected", reason: "out-of-date" };
        if (this.#briefs.find(command.discussionId)?.plan) return { status: "rejected", reason: "out-of-date" };
        if (!this.#mayKeepDesign(command.discussionId, command.brief)) return { status: "rejected", reason: "unknown-design" };
        if (this.#isOutOfDate(command.discussionId, command.brief)) return { status: "rejected", reason: "out-of-date" };
        this.#options.change(() => this.#save(command.discussionId, command.brief));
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
        if (this.#isOutOfDate(draft.discussionId, brief)) return { status: "rejected", reason: "out-of-date" };
        this.#options.change(() => {
          const { [section]: _, ...others } = draft.choices;
          const saved = this.#save(draft.discussionId, brief);
          this.#briefs.setChoices(draftId, choice === null ? others : { ...others, [section]: choice });
          return [...saved, this.#changed(draftId)];
        });
        return { status: "accepted" };
      }
      case "brief.approve":
        return this.#approve(command);
      case "brief.bundle":
        return this.#bundle(command.revisionId);
      case "brief.mockup":
        return this.#mockup(command.revisionId, command.designId);
      case "brief.changes": {
        const changes = this.#briefs.changes(command.updateId);
        return changes ? { status: "loaded", ...changes } : { status: "rejected", reason: "unknown-update" };
      }
    }
  }

  readonly #copies = new Map<string, { base: Brief; name: string; mainId: string }>();

  beginThread(mainId: string, id: string, folder: string, restored?: Brief) {
    if (!restored && !this.#copies.has(mainId)) this.prepareFile(mainId);
    const base = restored ?? this.#briefs.find(mainId) ?? emptyBrief;
    const name = id === mainId ? "brief.md" : `thread-${id}.md`;
    if (!restored && id !== mainId) writeBriefFile(folder, documentText(base), name);
    this.#copies.set(id, { base, name, mainId });
    return { name, base };
  }

  refreshThread(id: string, folder: string, runId: string, final: boolean) {
    const copy = this.#copies.get(id);
    if (!copy) return;
    if (copy.mainId === id) {
      // The main file can be behind the database while a parallel turn is running.
      this.syncFile(id, runId);
      if (final) {
        this.#copies.delete(id);
        this.prepareFile(id);
      }
      return;
    }
    if (!final) return;
    this.#copies.delete(id);
    const { mainId, base, name } = copy;
    this.syncFile(mainId);
    const file = readBriefFile(folder, name);
    if (!file || !file.text.trim()) return;
    const proposal = readDocument(base, contentOf(file.text));
    if (!proposal || documentText(proposal) === documentText(base)) return;
    const saved = this.#briefs.find(mainId) ?? emptyBrief;
    const next = mergeBrief(base, saved, proposal);
    const before = documentText(saved);
    const text = documentText(next);
    if (text === before) return;
    const brief = { ...next, agentVersion: saved.agentVersion + 1 };
    this.#options.change(() => {
      this.#briefs.save(mainId, brief);
      return [{ type: "brief.changed", update: this.#addUpdate(mainId, runId, "agent", before, text), brief }];
    });
    if (!this.#copies.has(mainId)) this.prepareFile(mainId);
  }

  /** After a closed discussion got the files of a turn that was cut off. `folder` is open, and `base` is the brief that the turn began with. */
  importThread(mainId: string, id: string, folder: string, runId: string, base: Brief) {
    this.beginThread(mainId, id, folder, base);
    if (id !== mainId) return this.refreshThread(id, folder, runId, true);
    try {
      this.#readFile(id, folder, runId);
    } finally {
      this.#copies.delete(id);
    }
  }

  /** Takes over what an agent wrote into the brief file. Without a change, nothing happens. */
  syncFile(discussionId: string, runId = this.#options.liveRunId(discussionId)) {
    try {
      const workspace = this.#workspaceOf(discussionId);
      if (workspace) this.#readFile(discussionId, workspace, runId);
    } catch {
      this.#options.record("brief.file-failed", { discussionId });
    }
  }

  /** Before an agent starts: the file has the brief that the person sees, also one from before there were files. */
  prepareFile(discussionId: string) {
    this.syncFile(discussionId, null);
    try {
      const workspace = this.#workspaceOf(discussionId);
      const saved = this.#briefs.find(discussionId);
      if (!workspace || !saved) return;
      const text = documentText(saved);
      const file = readBriefFile(workspace);
      const hasSameText = file ? textOf(saved, file.text) === text : text === "";
      if (!hasSameText) this.#briefs.setFileDigest(discussionId, writeBriefFile(workspace, text));
    } catch {
      this.#options.record("brief.file-failed", { discussionId });
    }
  }

  /** For the agent. Otherwise it can take a line of the person for an old one, and replace it with what it knows from elsewhere. */
  describeEdit(discussionId: string) {
    const edit = this.#briefs.lastEdit(discussionId);
    if (!edit) return undefined;
    const [before, after] = [edit.before.split("\n"), edit.text.split("\n")];
    const only = (lines: string[], others: string[]) => lines.filter((line) => line.trim() && !others.includes(line)).map((line) => `> ${line}`);
    const [added, removed] = [only(after, before), only(before, after)];
    const lines = [...(added.length ? ["They wrote:", ...added] : []), ...(removed.length ? ["They removed:", ...removed] : [])].join("\n");
    const rule = "The person edited ./brief/brief.md after your last change of it. Their edit is a decision. Keep it, also where project knowledge or another line of the brief says something else, until they decide otherwise in this discussion.";
    // They can also have put everything back.
    if (!lines) return undefined;
    return lines.length <= maxEditLength ? `${rule}\n${lines}` : rule;
  }

  /** The folder is never created here. A closed discussion can be in an archive, and a new folder would stand in its way. */
  #workspaceOf(discussionId: string) {
    const { projectsFolder, store } = this.#options;
    const discussion = store.findDiscussion(discussionId);
    if (!projectsFolder || !discussion || discussion.closedAt !== null) return undefined;
    const parts = brainstormPath(projectsFolder, discussion.homeProjectId, discussionId);
    return parts && existsSync(join(dirname(projectsFolder), ...parts)) ? openBrainstorm(projectsFolder, discussion.homeProjectId, discussionId) : undefined;
  }

  #readFile(discussionId: string, workspace: string, runId: string | null) {
    const file = readBriefFile(workspace);
    // An agent can empty or remove the file before it writes a new one. The brief stays until there are other words.
    if (!file || file.text.trim() === "" || file.digest === this.#briefs.fileDigest(discussionId)) return;
    const saved = this.#briefs.find(discussionId) ?? emptyBrief;
    const copy = this.#copies.get(discussionId);
    const incoming = readDocument(saved, contentOf(file.text));
    const next = copy && incoming ? mergeBrief(copy.base, saved, incoming) : incoming;
    if (copy && incoming) copy.base = incoming;
    if (!next) return this.#options.record("brief.file-unreadable", { discussionId });
    const [before, text] = [documentText(saved), documentText(next)];
    this.#options.change(() => {
      const brief = before === text ? saved : { ...next, agentVersion: saved.agentVersion + 1 };
      this.#briefs.save(discussionId, brief);
      this.#briefs.setFileDigest(discussionId, file.digest);
      if (before === text) return [];
      return [{ type: "brief.changed", update: this.#addUpdate(discussionId, runId, "agent", before, text), brief }];
    });
  }

  /** What a window saves is based on the brief that it shows. The file comes first, because the agent can have changed it a moment ago. */
  #isOutOfDate(discussionId: string, { agentVersion }: Brief) {
    this.syncFile(discussionId);
    return agentVersion !== (this.#briefs.find(discussionId) ?? emptyBrief).agentVersion;
  }

  /** Every change by the person goes through here, so the agent always finds it in the file. */
  #save(discussionId: string, brief: Brief): WorkspaceChange[] {
    const [before, text] = [documentText(this.#briefs.find(discussionId) ?? emptyBrief), documentText(brief)];
    this.#briefs.save(discussionId, brief);
    const copy = this.#copies.get(discussionId);
    if (copy) copy.base = brief;
    if (before === text) return [];
    try {
      const workspace = this.#workspaceOf(discussionId);
      if (workspace) this.#briefs.setFileDigest(discussionId, writeBriefFile(workspace, text));
    } catch {
      // The database has it, and the next run writes the file again.
      this.#options.record("brief.file-failed", { discussionId });
    }
    return [{ type: "brief.changed", update: this.#addUpdate(discussionId, null, "user", before, text), brief: null }];
  }

  #addUpdate(discussionId: string, runId: string | null, author: "agent" | "user", before: string, text: string) {
    return this.#briefs.addUpdate({ id: `update-${randomUUID()}`, discussionId, runId, author, updatedAt: new Date().toISOString() }, before, text);
  }

  isDrafting(discussionId: string) {
    return [...this.#live.values()].some((live) => live.discussionId === discussionId);
  }

  close() {
    for (const live of [...this.#live.values()]) this.#close(live);
  }

  /** Validate all references, including those after the first page. */
  #hasOwnDesign(discussionId: string, { artifacts }: Pick<Brief, "artifacts">) {
    const designs = artifacts.filter(({ kind }) => kind === "design");
    return new Set(designs.map(d => d.id)).size === designs.length && designs.every((design) => this.#options.designs.mayJoin(discussionId, design));
  }

  /** A design that was lost after it joined must not hold up the words around it. Only an approval needs it. */
  #mayKeepDesign(discussionId: string, brief: Brief) {
    if (brief.plan || this.#briefs.find(discussionId)?.plan) return false;
    if (this.#hasOwnDesign(discussionId, brief)) return true;
    const saved = this.#briefs.find(discussionId)?.artifacts.filter(({ kind }) => kind === "design") ?? [];
    return saved.length > 0 && isDeepStrictEqual(saved, brief.artifacts.filter(({ kind }) => kind === "design"));
  }

  #bundle(revisionId: string): BriefResults["brief.bundle"] {
    const brief = this.#briefs.findRevision(revisionId);
    if (!brief) return { status: "rejected", reason: "unknown-brief" };
    const reference = briefDesign(brief);
    if (!reference) return { status: "loaded", bundle: { brief, design: null } };
    const designs = [];
    for (const ref of briefDesigns(brief)) {
      const frozen = this.#briefs.page(brief.id, ref.revision!);
      const design = frozen ?? (this.#options.designs.mayJoin(brief.discussionId, ref) && this.#options.designs.find(ref.revision!));
      if (!design) return { status: "rejected", reason: "missing-design" };
      designs.push({ ...design, html: frozen?.html ?? this.#briefs.mockup(brief.id) ?? design.html });
    }
    return { status: "loaded", bundle: { brief, design: designs[0]!, ...(designs.length > 1 && { designs }) } };
  }

  /** Only the page that was approved. A page of the workspace can have changed since, so it never takes the place of a missing one. */
  #mockup(revisionId: string, designId?: string): BriefResults["brief.mockup"] {
    const brief = this.#briefs.findRevision(revisionId);
    if (!brief) return { status: "rejected", reason: "unknown-brief" };
    const reference = designId ? briefDesigns(brief).find(d => d.revision === designId) : briefDesign(brief);
    const mockup = reference && readyMockup(this.#options.store, brief, reference.revision!);
    if (!mockup?.html || !mockup.isExact) return { status: "rejected", reason: "missing-design" };
    return { status: "loaded", html: mockup.html, ...(mockup.title && { title: mockup.title }), isInteractive: reference!.revision!.startsWith("studio-") };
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
    const catalog = this.#options.catalog();
    if (overflow) return { reason: "too-long", ...overflow };
    if (input.sources.length === 0) return { reason: "nothing-to-read" };
    if (!selection) return { reason: "no-agent" };
    // Said first, because signing in or another model would not help.
    const isKnown = catalog.backends.some(({ id }) => id === selection.backendId);
    if (isKnown && !this.#canResearch(selection.backendId) && !(agent.connectIsolated && agent.canIsolate?.(selection.backendId))) return { reason: "drafting-unsupported" };
    const reason = findSelectionProblem(catalog, selection);
    return reason ? { reason } : null;
  }

  #start({ discussionId, draftId, selection, brief }: Extract<BriefCommand, { type: "brief.draft" }>): BriefResults["brief.draft"] {
    const { store, agent, record, change } = this.#options;
    if (!store.hasDiscussion(discussionId)) return { status: "rejected", problem: { reason: "unknown-discussion" } };
    const existing = this.#briefs.findDraft(draftId);
    if (existing) return existing.discussionId === discussionId ? { status: "accepted", duplicate: true } : { status: "rejected", problem: { reason: "id-conflict" } };
    if (!this.#mayKeepDesign(discussionId, brief)) return { status: "rejected", problem: { reason: "unknown-design" } };
    if (this.#isOutOfDate(discussionId, brief)) return { status: "rejected", problem: { reason: "out-of-date" } };
    if (this.isDrafting(discussionId)) return { status: "rejected", problem: { reason: "draft-active" } };
    const built = this.#read(discussionId, brief);
    const problem = this.#problemWith(selection, built);
    if (problem) return { status: "rejected", problem };

    const { input } = built;
    const base = Object.fromEntries(briefSections.map((section) => [section, brief[section]])) as Record<BriefSection, string>;
    const research = this.#canResearch(selection.backendId);
    const live: LiveDraft = { research, id: draftId, discussionId, isLive: false, connection: undefined, lastSequence: 0, reply: "", problem: undefined, timer: undefined, startedAt: Date.now() };
    change(() => {
      const saved = this.#save(discussionId, brief);
      this.#briefs.addDraft({ id: draftId, discussionId, status: "running", failure: null, agent: selection, effectiveAgent: null, usage: null, input, base, proposal: null, droppedItems: 0, choices: {}, startedAt: new Date().toISOString() });
      return [...saved, this.#changed(draftId)];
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
      case "blocked":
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
    if (brief.openQuestions.trim()) return { status: "rejected", reason: "open-questions" };
    if (brief.goal.trim() === "") return { status: "rejected", reason: "goal-missing" };
    if (!this.#hasOwnDesign(discussionId, brief) || briefDesigns(brief).some(page => !store.designs.isApproved(page.revision!))) return { status: "rejected", reason: "unknown-design" };
    if (this.#isOutOfDate(discussionId, brief)) return { status: "rejected", reason: "out-of-date" };
    const plan = this.#briefs.find(discussionId)?.plan;
    const outcome = brief.artifacts.find(ref => ref.kind === "outcome");
    if (plan || outcome) {
      const row = plan && planRows(plan, discussionId, this.#briefs.revisions(discussionId), store.implementations.snapshot()).find(r => r.node.id === outcome?.id);
      const linked = designFlows(store.designs.of(discussionId), discussionId).approved.filter(page => row?.node.mockups.includes(page.directionId));
      if (!isDeepStrictEqual(linked.map(page => page.id), briefDesigns(brief).map(ref => ref.revision))) return { status: "rejected", reason: "out-of-date" };
      if (!row || (row.node.type === "experiment" && experimentProblem(row.node.document)) || row.blocked || row.run || row.node.title !== outcome?.label || documentText(readDocument(emptyBrief, row.node.document)!) !== documentText(brief) ||
          briefDesigns(brief).some(page => !row.node.mockups.includes(page.id))) return { status: "rejected", reason: "out-of-date" };
    }
    const { decisions } = store.handoffRecords(discussionId);
    // The user approves what is on screen. A window that is behind would approve something else.
    if (renderBrief({ discussion, projects: store.projects(), decisions, brief }) !== markdown) return { status: "rejected", reason: "out-of-date" };
    change(() => {
      const revision: BriefRevision = {
        id: revisionId,
        discussionId,
        number: this.#briefs.nextNumber(discussionId),
        title: outcome?.label ?? discussion.title,
        markdown,
        evidence: currentEvidence(brief),
        decisions: includedDecisions({ discussion, decisions, brief }).map(({ id, sourceEntryId }) => ({ decisionId: id, sourceEntryId })),
        artifacts: brief.artifacts.map(ref => {
          if (plan && ref.kind === "outcome") return { ...ref, ...(plan.outcomes.find(node => node.id === ref.id)?.type === "experiment" && { briefType: "experiment" as const }), revision: "version-" + (plan.history?.[ref.id]?.version ?? brief.agentVersion) };
          const page = ref.kind === "design" && store.designs.find(ref.revision!);
          return page && page.studio ? { ...ref, digest: page.studio.digest, title: page.title } : ref;
        }),
        approvedAt: new Date().toISOString(),
      };
      const saved = plan ? [] : this.#save(discussionId, brief);
      // Studio can replace a page in place without changing its revision ID.
      const pages = briefDesigns(brief).map(d => this.#options.designs.find(d.revision!)!);
      const singleStatic = pages.length === 1 && !pages[0]!.studio;
      this.#briefs.addRevision(revision, singleStatic ? pages[0]!.html : null);
      if (!singleStatic) for (const page of pages) this.#briefs.addPage(revision.id, page);
      return [...saved, { type: "brief.approved", revision }];
    });
    record("brief.approved", { discussionId });
    return { status: "accepted" };
  }

  #changed(draftId: string): WorkspaceChange {
    return { type: "brief.draft-changed", draft: this.#briefs.findDraft(draftId) as BriefDraft };
  }
}

/** Agents like to start with a title. The discussion has one already. */
const contentOf = (text: string) => storableText(text).replace(/^\s*#[ \t].*(?:\n|$)/, "");

function textOf(saved: Brief, file: string) {
  const brief = readDocument(saved, contentOf(file));
  return brief && documentText(brief);
}
