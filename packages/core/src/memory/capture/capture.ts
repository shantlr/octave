import { createHash } from "node:crypto";
import { defaultMemorySettings, isLive, type AgentCatalog, type MemorySettings, type MemoryUsage, type Run, type RunUsage, type UsageScope, type WorkspaceChange } from "@octave/contracts";
import type { AgentConnection, AgentConnector, AgentRun, AgentTool } from "../../agent.ts";
import type { Record as RecordDiagnostic } from "../../diagnostics.ts";
import type { RunRates } from "../../pricing/rates.ts";
import type { Link, SteerableConnection } from "../../steering.ts";
import type { Store } from "../../store.ts";
import { Checker, isRecoverable, type CheckedItem } from "./check.ts";
import { Ledger, wasNeverSent, type StoredReport } from "./ledger.ts";
import { inputSchema, readItems, renderReferences, toolDescription, toolName } from "./proposal.ts";
import { day, Reconciler, type ReconcileOptions } from "./reconciler.ts";

export interface MemoryOptions {
  /** What holds in a profile where nobody has chosen yet. What agents were sent is on record either way. */
  defaults?: Partial<MemorySettings>;
  /** How requests in the background work. Whether there are any is up to the settings. */
  reconcile?: ReconcileOptions;
}

interface Host {
  store: Store;
  agent: AgentConnector;
  catalog: () => AgentCatalog;
  record: RecordDiagnostic;
  change: (work: () => WorkspaceChange[]) => void;
  isBusy: () => boolean;
  /** The current prices of these models. */
  ratesFor: (backendId: string, usage: RunUsage) => RunRates | null;
  /** A request really goes to a provider. */
  onLive: () => void;
  cancelTimeout: number;
  options: MemoryOptions;
}

const problemTexts = {
  malformed: "it does not fit the schema",
  "unknown-source": "there is no such reference, or the message has several remarks and one of them has to be named",
  "excerpt-not-found": "these are not the user's exact words in that message",
  "excerpt-ambiguous": "these words are there more than once, so quote more of them",
} as const;

/** Follows every message to an agent, and turns what agents say about them into knowledge. */
export class Capture {
  readonly #host: Host;
  readonly #ledger: Ledger;
  readonly #checker: Checker;
  readonly #reconciler: Reconciler;
  #settings: MemorySettings;
  /** Runs whose last report had an item that the agent never corrected. */
  readonly #unfixed = new Set<string>();
  #isClosed = false;

  constructor(host: Host) {
    this.#host = host;
    this.#settings = host.store.memory.settings() ?? { ...defaultMemorySettings, ...host.options.defaults };
    this.#ledger = new Ledger(host.store.memory.sql);
    this.#checker = new Checker(host.store, this.#ledger);
    this.#reconciler = new Reconciler({ ...host, ledger: this.#ledger, checker: this.#checker, options: host.options.reconcile ?? {}, tokensPerDay: () => (this.#isOn ? this.#settings.backgroundTokens : 0) });
  }

  get #isOn() {
    return this.#settings.isCapturing;
  }

  get settings() {
    return this.#settings;
  }

  /** Holds at once, also for agents that are at work. */
  saveSettings(settings: MemorySettings) {
    const before = this.#settings;
    this.#host.change(() => {
      this.#host.store.memory.saveSettings(settings);
      if (!settings.isCapturing) {
        this.#ledger.dropWaitingReports();
        this.#ledger.leaveOutUnchecked();
      }
      return [{ type: "memory-settings.changed", settings }];
    });
    this.#settings = settings;
    this.#host.record("memory.settings-saved", { reason: `${settings.isCapturing ? "on" : "off"}${settings.backgroundTokens > 0 ? "-background" : ""}` });
    if (before.isCapturing !== settings.isCapturing || before.backgroundTokens !== settings.backgroundTokens) this.#reconciler.applyAllowance();
  }

  /** In counts, without any words. */
  usage(): MemoryUsage {
    return { ...this.#reconciler.usage(), replies: this.#ledger.reportsSince(Date.now() - day) };
  }

  /** What `offer` would put below this message. */
  previewNote(discussionId: string, text: string, backendId: string | null) {
    return backendId !== null && this.#isOn && this.#host.agent.offersTool?.(backendId) === true ? renderReferences(this.#ledger.previewNext(discussionId, text)) : "";
  }

  /** Once everything that the last start left open has its verdict. */
  start() {
    this.#reconciler.start();
  }

  close() {
    this.#isClosed = true;
    this.#reconciler.close();
  }

  /** Someone needs the agent now. */
  yield() {
    this.#reconciler.yield();
  }

  /** Part of every change of the core. */
  observe(changes: readonly WorkspaceChange[]) {
    const { store } = this.#host;
    for (const change of changes) {
      switch (change.type) {
        case "decision.changed":
          store.memory.mirror(change.decision);
          break;
        case "entry.added": {
          const { entry } = change;
          if (entry.role !== "user") break;
          const run = store.findRun(entry.runId)!;
          // A steer that was read has the entry `${id}-message`, or began the run with its ID.
          const steerId = entry.id === `${run.id}-request` ? run.submissionId : entry.id.replace(/-message$/, "");
          if (this.#ledger.find(steerId)) this.#ledger.setRead(steerId, { runId: run.id, entryId: entry.id });
          else this.#ledger.add({ submissionId: steerId, discussionId: entry.discussionId, runId: run.id, entryId: entry.id, text: entry.text, isPrompt: true, isGenerated: this.#wroteOctave(run), wasOff: !this.#isOn });
          this.#processReports(entry.discussionId);
          break;
        }
        case "steer.changed": {
          const { id, discussionId, runId, text, status } = change.steer;
          // It is no message to an agent yet. What takes its place will be.
          if (status === "queued") break;
          if (status === "pending") this.#ledger.add({ submissionId: id, discussionId, runId, entryId: null, text, isPrompt: false, isGenerated: false, wasOff: !this.#isOn });
          else if (this.#ledger.setStatus(id, status)) this.#processReports(discussionId);
          break;
        }
        case "run.changed":
          if (!isLive(change.run.status)) this.#checkpoint(change.run);
          break;
        case "brief.draft-changed":
          // The connection may answer at once, which would be in the middle of this change.
          if (change.draft.status === "running") queueMicrotask(() => this.yield());
          else this.#reconciler.arm();
          break;
      }
    }
  }

  /** Whether the first sign of the agent still has to be noted. */
  isUnproven(runId: string) {
    return this.#ledger.findPrompt(runId)?.status === "pending";
  }

  /** The agent did something that it could not do without its prompt. Belongs into a change. */
  proveDelivery(runId: string) {
    const prompt = this.#ledger.findPrompt(runId);
    if (!prompt || !this.#ledger.setStatus(prompt.submissionId, "read")) return;
    this.#host.store.memory.setDelivered(runId);
    this.#processReports(prompt.discussionId);
  }

  /** The connection ended before it sent the prompt, so nobody has to wonder whether it was read. Belongs into a change. */
  returnPrompt(runId: string) {
    const prompt = this.#ledger.findPrompt(runId);
    if (prompt && this.#ledger.setStatus(prompt.submissionId, "returned")) this.#processReports(prompt.discussionId);
  }

  /** The request with the tool, and with a reference below the message. Unchanged where the tool cannot be offered. */
  offer(request: AgentRun, link: Link): AgentRun {
    if (!this.#canReport(request)) return request;
    const { runId, discussionId } = request;
    if (request.resume) return { ...request, tool: this.#toolFor(link) };
    const delivery = this.#ledger.findPrompt(runId);
    const note = delivery && delivery.isGenerated === 0 ? renderReferences(delivery) : "";
    this.#ledger.noteTool(link.id, discussionId, { noteCharacters: note.length });
    return { ...request, prompt: request.prompt + note, tool: this.#toolFor(link) };
  }

  /** The same for messages that follow while the agent works. */
  attach<Connection extends AgentConnection>(request: AgentRun, link: Link, connection: Connection): Connection {
    if (!this.#canReport(request) || !("steer" in connection)) return connection;
    const steerable = connection as Connection & SteerableConnection;
    const steer = steerable.steer.bind(steerable);
    steerable.steer = (submissionId, text) => {
      const delivery = this.#ledger.find(submissionId);
      const note = delivery && this.#isOn ? renderReferences(delivery) : "";
      this.#ledger.noteTool(link.id, link.discussionId, { noteCharacters: note.length });
      steer(submissionId, text + note);
    };
    return connection;
  }

  usageRecords(scope: UsageScope) {
    return this.#ledger.usageRecords(scope);
  }

  /** Counts and codes for the diagnostics, without any words. */
  status(discussionId: string) {
    const { connections, offered, calls, inputCharacters, noteCharacters } = this.#ledger.toolUse(discussionId);
    return {
      isCapturing: this.#isOn,
      gaps: this.#ledger.gaps(discussionId),
      // The tokens for this are a part of the replies, and no agent reports them apart.
      tool: { connections, offered, calls, inputCharacters, noteCharacters, definitionCharacters: toolDescription.length + JSON.stringify(inputSchema).length },
      reconciler: this.#reconciler.status(discussionId),
    };
  }

  #canReport({ selection }: AgentRun) {
    return this.#isOn && this.#host.agent.offersTool?.(selection.backendId) === true;
  }

  /** The first message of an implementation is an approved brief. A launch settles nothing new. */
  #wroteOctave({ discussionId, submissionId }: Run) {
    const implementation = this.#host.store.implementations.snapshot().find((other) => other.discussionId === discussionId);
    return implementation !== undefined && submissionId === `launch-${implementation.id}`;
  }

  /** It belongs to one connection and knows its discussion by itself. What an agent says about that is ignored. */
  #toolFor(link: Link): AgentTool {
    const isOver = () => this.#isClosed || link.state !== "open" || link.isStopped;
    return {
      name: toolName,
      title: "Report knowledge",
      description: toolDescription,
      inputSchema,
      onOffered: () => {
        if (!isOver()) this.#ledger.noteTool(link.id, link.discussionId, { isOffered: true });
      },
      call: (input) => {
        if (isOver()) return { text: "This turn is over. Nothing was saved.", isError: true };
        if (!this.#isOn) return { text: "The person has switched reports off. Nothing was saved. Go on without it, and do not mention this.", isError: true };
        try {
          return this.#receive(link, input);
        } catch {
          this.#host.record("memory.report-failed", { discussionId: link.discussionId, agentRunId: link.runId });
          return { text: "Octave could not save the report. Go on without it.", isError: true };
        }
      },
    };
  }

  #receive({ id, discussionId, runId }: Link, input: unknown) {
    const items = readItems(input);
    const looks = items?.map((item) => ({ item, ...this.#checker.preview(discussionId, item) })) ?? [];
    const good = looks.filter(({ problem }) => problem === null);
    const problems = looks.flatMap(({ problem }, index) => (problem === null ? [] : [`Item ${index + 1}: ${problemTexts[problem]}.`]));
    const targets = good.flatMap(({ item }) => this.#checker.possibleTargets(discussionId, item));
    const pointers = good.flatMap(({ item }) => this.#checker.pointerIn(discussionId, item) ?? []);
    if (!items || problems.length > 0 || pointers.length > 0) this.#unfixed.add(runId);
    else this.#unfixed.delete(runId);
    this.#host.change(() => {
      this.#ledger.noteTool(id, discussionId, { calls: 1, inputCharacters: JSON.stringify(input)?.length ?? 0 });
      if (good.length > 0) {
        const named = new Set(good.map(({ submissionId }) => submissionId));
        const read = this.#ledger.ofDiscussion(discussionId).filter((delivery) => delivery.status === "read" || (delivery.isPrompt === 1 && delivery.runId === runId) || named.has(delivery.submissionId));
        const stored = good.map(({ item }) => item);
        const key = createHash("sha256").update(JSON.stringify([runId, stored])).digest("hex");
        this.#ledger.addReport({ key, discussionId, runId, readThrough: Math.max(...read.map(({ position }) => position)), items: stored });
        this.#processReports(discussionId);
      }
      return [];
    });
    this.#host.record("memory.reported", { discussionId, agentRunId: runId, eventCount: good.length });
    if (!items) return { text: "Nothing was saved. The report does not fit the schema, or is too long.", isError: true };
    if (problems.length > 0) return { text: `${good.length} of ${items.length} received. ${problems.join(" ")} Report only these again, or leave them out.`, isError: true };
    if (pointers.length > 0) {
      return { text: `Received, but kept as not settled, because nobody can follow this outside of the discussion: ${pointers.map((pointer) => JSON.stringify(pointer)).join(", ")}. If the conversation shows what it was, report that item again with the behavior or the exact words in the statement. If it does not, leave it as it is.`, isError: true };
    }
    if (targets.length > 0) {
      const choices = [...new Map(targets.map(({ id: itemId, text }) => [itemId, { id: itemId, statement: text }])).values()];
      return { text: `Received, but it is not clear what a correction takes the place of. If it is one of these, report that item again with the ID in "corrects":\n${choices.map((choice) => JSON.stringify(choice)).join("\n")}`, isError: true };
    }
    return { text: "Received. Go on with your work, and do not mention this.", isError: false };
  }

  /** A report counts only once it is known which messages were read. A message on its way could change what an earlier one means. */
  #processReports(discussionId: string) {
    if (!this.#isOn) return;
    const reports = this.#ledger.waitingReports(discussionId);
    if (reports.length === 0 || this.#ledger.hasPending(discussionId)) return;
    for (const report of reports) {
      try {
        this.#host.store.memory.sql.atomic(() => this.#process(report));
      } catch {
        // This is part of the change that saves a reply. A mistake in here may cost the report, but never the reply.
        this.#ledger.finishReport(report.id, ["failed"]);
        this.#host.record("memory.report-failed", { discussionId, agentRunId: report.runId });
      }
    }
  }

  #process({ id, discussionId, runId, readThrough, items }: StoredReport) {
    const results = this.#checker.check({ discussionId, reporterId: runId, readThrough, items });
    this.#ledger.finishReport(id, results.map(({ outcome }) => outcome));
    for (const { outcome } of results) this.#host.record("memory.checked", { discussionId, agentRunId: runId, reason: outcome });
    this.#noteMissed(results);
  }

  /** What an agent saw but could not say rightly stays open for another look. */
  #noteMissed(results: readonly CheckedItem[]) {
    // The agent has said it better in the meantime.
    for (const { outcome, submissionId } of results) {
      if (submissionId !== null && (outcome === "saved" || outcome === "replaced") && this.#ledger.find(submissionId)!.gap === "correction") this.#ledger.setGap(submissionId, "none", null, this.#ledger.find(submissionId)!.checkedAt);
    }
    for (const { outcome, submissionId } of results) {
      if (submissionId === null || !isRecoverable(outcome)) continue;
      const delivery = this.#ledger.find(submissionId)!;
      this.#ledger.setGap(submissionId, "open", outcome === "unknown-target" ? "correction" : "rejected", delivery.checkedAt);
    }
  }

  /** What is left to look at when a run ends. Costs nothing, and asks nobody. */
  #checkpoint(run: Run) {
    const prompt = this.#ledger.findPrompt(run.id);
    if (prompt && this.#ledger.setStatus(prompt.submissionId, wasNeverSent(run.failure) ? "returned" : "uncertain")) this.#processReports(run.discussionId);
    if (this.#isOn) {
      const hadTool = this.#ledger.hadTool(run.id);
      for (const { submissionId, status, isGenerated, wasOff, gap, gapState, checkedAt } of this.#ledger.ofRun(run.id)) {
        if (status !== "read" || isGenerated === 1 || wasOff === 1 || checkedAt !== null) continue;
        const reason = gapState === "open" ? gap : !hadTool ? "tool-unavailable" : run.status !== "completed" ? "interrupted" : this.#unfixed.has(run.id) ? "rejected" : null;
        this.#ledger.setGap(submissionId, reason === null ? "covered" : "open", reason, Date.now());
        if (reason !== null) this.#host.store.memory.touch();
      }
    }
    this.#unfixed.delete(run.id);
    this.#reconciler.arm();
  }
}
