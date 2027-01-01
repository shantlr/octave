import { withoutSelectedDesign, type DecisionRecord, type Discussion, type Entry, type KnowledgeItem, type KnowledgePreview, type MemoryCommand, type MemoryResults, type PlannedKnowledge, type UsedKnowledge, type WorkspaceChange } from "@octave/contracts";
import { buildDiscussionHandoff, defaultHandoffLimits, messageMarker, renderDiscussionHandoff, type HandoffOverflow } from "../../discussion-handoff.ts";
import type { Store, StoredSession } from "../../store.ts";
import type { MemoryFrame, MemoryItem, MemoryPort, MemoryRef } from "../contract.ts";
import { refOf } from "./render.ts";
import { decisionOf, hasException, knowledgeLimit, selectKnowledge, type Selected, type Selection } from "./select.ts";
import { buildQuery, lookupOf, subjectOf } from "./terms.ts";
import { ownWords } from "../capture/ledger.ts";
import { titleOfLaunch } from "../../implementations/scope.ts";
import { withhold, type Revoked } from "./withhold.ts";

interface Host {
  store: Store;
  /** What goes below a message, so that the agent can report about it. */
  noteFor: (discussionId: string, text: string, backendId: string | null) => string;
  change: (work: () => WorkspaceChange[]) => void;
  /** What a new session of an implementation has to know first. */
  introductionFor: (discussionId: string) => string | undefined;
}

export interface ContextRequest {
  discussion: Discussion;
  text: string;
  /** `null` while nobody has chosen an agent. */
  backendId: string | null;
}

/** Everything that goes to the agent with one message. */
export interface Context {
  status: "ready";
  session: KnowledgePreview["session"];
  /** The session to go on with. Missing when a new one starts. */
  previous: StoredSession | undefined;
  prompt: string;
  knowledge: Knowledge;
}

interface Knowledge extends Selection {
  frame: MemoryFrame;
  /** The topics come from an earlier message. */
  isEarlier: boolean;
  /** What a new session never gets to know. */
  revokedIds: ReadonlySet<string>;
}

/** Thrown inside the change that saves a run, so that nothing of it is saved. */
export class StaleKnowledge extends Error {
  override name = "StaleKnowledge";
}

/** The one place that decides what an agent is told besides the message. The preview and the message itself both come from here. */
export class Recall {
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  compose({ discussion, text, backendId }: ContextRequest): Context | HandoffOverflow {
    const { store, introductionFor } = this.#host;
    const latest = store.latestSession(discussion.id);
    // Another backend has answered since then, so an older session would miss a part of the discussion.
    const previous = latest?.backendId === backendId && latest.providerSessionId !== null ? latest : undefined;

    // Until the first message or the person names it, the title says nothing.
    const title = discussion.isTitleProvisional ? "" : discussion.title;
    // The mockup beside the message would bring in knowledge about mockups, whatever the message is about.
    // Octave wrote the sentence around the title of a launched brief.
    const words = titleOfLaunch(text) ?? withoutSelectedDesign(text);
    const earlier = store.memory.latestMessages(discussion.id).map((message) => titleOfLaunch(message) ?? ownWords(message));
    const request = { message: words, title, earlier, projectName: store.projects().find(({ id }) => id === discussion.homeProjectId)?.name ?? "" };
    const joining = subjectOf({ ...request, isJoining: true });
    const query = [buildQuery(words, title), ...joining.search].join(" ");
    const { topics, words: said, isEarlier } = lookupOf(request, store.memory.topics(discussion.id));
    const frame = store.memory.read(discussion.id, latest?.id ?? null, query, topics.flatMap(({ spellings }) => spellings));
    const states = store.lifecycle.progress();
    const roots = store.memory.roots();
    const source = {
      ...sourceOf(frame),
      topics,
      words: said,
      stateOf: (id: string) => states.get(id),
      rootOf: (id: string) => {
        const root = roots.get(id);
        return root?.projectId === discussion.homeProjectId ? root : undefined;
      },
      homeProjectId: discussion.homeProjectId,
      limit: knowledgeLimit,
    };
    if (previous && !this.#mustRenew(discussion.id, previous, frame)) {
      const selection = selectKnowledge({ ...source, sent: sentOf(frame), decisions: this.#decisionsOf(frame), handedOver: [], subject: subjectOf(request), returned: new Set(frame.withheld), listed: new Set(frame.listed) });
      if (selection.untold.length === 0) {
        const prompt = selection.text === "" ? text : [selection.text, messageMarker, text].join("\n\n");
        return { status: "ready", session: "continued", previous, prompt, knowledge: { ...selection, frame, isEarlier, revokedIds: new Set() } };
      }
    }

    const records = store.handoffRecords(discussion.id);
    const told = this.#told(discussion.id, records.entries, frame);
    const revoked = this.#revoked(discussion.id, frame, told, records.entries);
    const { decisions, entries: allowed } = withoutRevoked(records, frame, revoked);
    const handedOver = decisions.filter(({ status }) => status === "active");
    const selection = selectKnowledge({ ...source, sent: new Map(), decisions: records.decisions, handedOver, subject: joining, corrected: correctedIds(frame, told) });
    const knowledge = selection.text;
    const entries = withhold(allowed, selection.untold.map(({ id }) => ({ id, text: undefined, entryId: null, runIds: told.get(id)!.runIds, isCorrected: true })));
    // Knowledge has a limit of its own, so a big topic never takes the place of what was said here.
    const handoff = buildDiscussionHandoff({ discussionId: discussion.id, decisions, entries });
    if (handoff.status !== "ready") return handoff;

    const isWithheld = entries.length < records.entries.length;
    const isNews = handoff.decisions.length + handoff.messages.length + handoff.omitted.messages > 0 || isWithheld;
    const introduction = introductionFor(discussion.id);
    const before = isNews ? renderDiscussionHandoff(handoff, { knowledge, isWithheld, refs: refsOf(selection, handedOver) }) : knowledge === "" ? undefined : `${knowledge}\n\n${messageMarker}`;
    return {
      status: "ready",
      session: previous ? "renewed" : "new",
      previous: undefined,
      prompt: [introduction, before, text].filter((part) => part !== undefined).join("\n\n"),
      knowledge: { ...selection, frame, isEarlier, revokedIds: new Set(revoked.map(({ id }) => id)) },
    };
  }

  /** Belongs into the change that saves the run. */
  stage({ session, knowledge }: Context, { discussionId, sessionId, runId }: { discussionId: string; sessionId: string; runId: string }) {
    const { used, topics, frame, text } = knowledge;
    const refs = (items: Selected[]) => items.map(({ item: { id, revision } }) => ({ id, revision }));
    const result = this.#host.store.memory.stage({
      discussionId,
      sessionId,
      runId,
      expectedVersion: frame.version,
      // Everything that holds for this message, also what the agent already has.
      selected: refs(used.filter(({ use }) => use !== "ended")),
      // Everything that this message tells the agent, also that something holds no longer.
      injected: refs(used.filter(({ use }) => use !== "known")),
      characters: text.length,
      listed: topics.filter(({ titles }) => titles === "new").map(({ name }) => name),
      ...(session !== "continued" && { withheld: [...knowledge.revokedIds] }),
    });
    if (result === "stale") throw new StaleKnowledge();
  }

  handle<Type extends KnowledgeCommand["type"]>(command: Extract<KnowledgeCommand, { type: Type }>): MemoryResults[Type];
  handle(command: KnowledgeCommand): MemoryResults[KnowledgeCommand["type"]] {
    const { store } = this.#host;
    const port = store.memory;
    const discussion = store.findDiscussion(command.discussionId);
    switch (command.type) {
      case "memory.preview":
        return discussion ? this.#preview({ discussion, text: command.text, backendId: command.agent?.backendId ?? null }) : { status: "rejected", reason: "unknown-discussion" };
      case "memory.source":
        return (discussion && this.#source(port, discussion, command.ref)) || { status: "rejected", reason: "hidden" };
      case "memory.edit": {
        if (!discussion) return { status: "rejected", reason: "denied" };
        const outcome: { result: ReturnType<MemoryPort["edit"]> } = { result: "denied" };
        this.#host.change(() => {
          outcome.result = port.edit(discussion.id, command.version, command.ref, command.edit);
          // The storage reports the change itself.
          return [];
        });
        return outcome.result === "saved" ? { status: "accepted" } : { status: "rejected", reason: outcome.result };
      }
      case "memory.request":
        if (!discussion) return { status: "rejected", reason: "unknown-discussion" };
        this.#host.change(() => {
          port.request(discussion.id, command.ids, command.isWanted);
          return [];
        });
        return { status: "accepted" };
      case "memory.replies":
        return discussion ? port.replies(discussion.id) : [];
      case "memory.past":
        return discussion && store.findRun(command.runId)?.discussionId === discussion.id ? this.#past(port, discussion, command.runId) : { status: "rejected", reason: "unknown-run" };
    }
  }

  #preview(request: ContextRequest): MemoryResults["memory.preview"] {
    const context = this.compose(request);
    if (context.status !== "ready") return { status: "rejected", reason: "decisions-too-long", characters: context.requiredCharacters, limit: context.availableCharacters };
    const { used, topics, related, text, frame, isEarlier } = context.knowledge;
    const { discussion, backendId } = request;
    const excluded = new Set(frame.excludedIds);
    return {
      status: "loaded",
      preview: {
        version: frame.version,
        session: context.session,
        used: this.#describe(discussion, used).map((entry, index): PlannedKnowledge => {
          const { part, topic, matches } = used[index]!;
          return { ...entry, part, ...(topic !== undefined && { topic }), ...(matches && { matches }) };
        }),
        topics: topics.map(({ name, total, more, titles }) => ({ name, total, isEarlier, isListed: titles === "known", more: more.map(({ title, items }) => ({ title, items: items.map((item) => this.#view(discussion.id, item)) })) })),
        requestedIds: [...frame.requestedIds],
        related: related.map(({ item, reason }) => ({ item: this.#view(discussion.id, item), reason })),
        excluded: frame.candidates.filter(({ id, state }) => excluded.has(id) && state !== "withdrawn").map((item) => this.#view(discussion.id, item)),
        context: text,
        // The message itself always stands last.
        before: context.prompt.slice(0, context.prompt.length - request.text.length),
        after: this.#host.noteFor(discussion.id, request.text, backendId),
        limit: knowledgeLimit,
      },
    };
  }

  #past(port: MemoryPort, discussion: Discussion, runId: string): MemoryResults["memory.past"] {
    const manifest = port.manifest(discussion.id, runId);
    if (!manifest) return { status: "rejected", reason: "not-recorded" };
    const { candidates, excludedIds } = port.read(discussion.id, this.#host.store.latestSession(discussion.id)?.id ?? null);
    const now = new Map(candidates.filter(({ id, state }) => state !== "withdrawn" && !excludedIds.includes(id)).map((item) => [item.id, item]));
    const [selected, injected] = [manifest.selected, manifest.injected].map((refs) => new Map(refs.map((ref) => [ref.id, ref])));
    const refs = [...new Map([...injected!, ...selected!]).values()];
    const shown = refs.flatMap((ref) => {
      const item = now.get(ref.id);
      return item ? [{ item, ref, use: !selected!.has(ref.id) ? ("ended" as const) : injected!.has(ref.id) ? ("new" as const) : ("known" as const) }] : [];
    });
    const used = this.#describe(discussion, shown);
    return { status: "loaded", used: used.map((entry, index) => ({ ...entry, isChangedSince: entry.item.revision !== shown[index]!.ref.revision })), goneCount: refs.length - shown.length, characters: manifest.characters };
  }

  #source(port: MemoryPort, { id, homeProjectId, linkedProjectIds }: Discussion, ref: MemoryRef): MemoryResults["memory.source"] | undefined {
    const source = port.source(id, ref);
    if (!source) return undefined;
    const entry = source.entryId === null ? undefined : this.#host.store.findEntry(source.entryId);
    const home = entry && this.#host.store.findDiscussion(entry.discussionId)?.homeProjectId;
    // A discussion of a project that is not on screen here must not be named.
    const isReachable = entry && (entry.discussionId === id || [homeProjectId, ...linkedProjectIds].includes(home!));
    return { status: "loaded", excerpt: source.excerpt, place: isReachable ? { discussionId: entry.discussionId, entryId: entry.id } : null };
  }

  #describe({ id, homeProjectId }: Discussion, used: readonly Pick<Selected, "item" | "use">[]): UsedKnowledge[] {
    const inForce = used.filter(({ use }) => use !== "ended").map(({ item }) => item);
    return used.map(({ item, use }) => ({ item: this.#view(id, item), use, hasException: use !== "ended" && hasException(item, inForce, homeProjectId) }));
  }

  /** Fields are picked one by one, so nothing else that a record carries can reach a window. */
  #view(discussionId: string, { id, revision, scope, topic, kind, state, text, isEvidence, reportedAt }: MemoryItem): KnowledgeItem {
    const shown = scope.kind === "project" ? { kind: scope.kind, projectId: scope.projectId } : { kind: scope.kind };
    return { id, revision, scope: shown, topic, kind, state, text, hasSource: this.#host.store.memory.source(discussionId, { id, revision }) !== null, ...(isEvidence && { isEvidence }), ...(kind === "problem" && reportedAt !== undefined && { reportedAt }) };
  }

  /** Nothing can be taken out of the history that a provider keeps. The only way is a session that never had it. */
  #mustRenew(discussionId: string, session: StoredSession, frame: MemoryFrame) {
    const withheld = new Set(frame.withheld);
    const sent = sentOf(frame);
    const taken = revokedIds(frame, sent.keys());
    if ([...taken].some((id) => sent.has(id))) return true;
    // From before there was a record, so it may have been told any decision of that time.
    const { older } = frame;
    if ([...taken].some((id) => older.ids.includes(id)) && older.runIds.some((id) => this.#host.store.findRun(id)?.sessionId === session.id)) return true;
    const sources = [...taken].flatMap((id) => {
      const entryId = withheld.has(id) ? null : this.#entryOf(discussionId, frame, id);
      return entryId === null ? [] : [entryId];
    });
    if (sources.length === 0) return false;
    // It read the messages of its own runs, and before those the latest ones in its handoff.
    const { entries } = this.#host.store.handoffRecords(discussionId);
    const first = entries.findIndex(({ runId }) => this.#host.store.findRun(runId)?.sessionId === session.id);
    const from = Math.max(0, first - defaultHandoffLimits.messages);
    return first !== -1 && entries.slice(from).some(({ id }) => sources.includes(id));
  }

  /** What the messages of this discussion brought along, by ID. A run from before the record can have brought any decision of that time. */
  #told(discussionId: string, entries: readonly Entry[], { older }: MemoryFrame) {
    const told = new Map<string, Told>(older.ids.map((id) => [id, { oldest: 1, runIds: new Set(older.runIds) }]));
    for (const runId of new Set(entries.map((entry) => entry.runId))) {
      const manifest = this.#host.store.memory.manifest(discussionId, runId);
      for (const { id, revision } of [...(manifest?.selected ?? []), ...(manifest?.injected ?? [])]) {
        const earlier = told.get(id);
        told.set(id, { oldest: Math.min(revision, earlier?.oldest ?? revision), runIds: new Set(earlier?.runIds).add(runId) });
      }
    }
    return told;
  }

  #revoked(discussionId: string, frame: MemoryFrame, told: ReadonlyMap<string, Told>, entries: readonly Entry[]): Revoked[] {
    const own = new Set(entries.map(({ id }) => id));
    const reached = (id: string, entryId: string | null) => frame.excludedIds.includes(id) || told.has(id) || (entryId !== null && own.has(entryId));
    return [...revokedIds(frame, [...told.keys(), ...sentOf(frame).keys()])].map((id) => ({
      id,
      text: frame.candidates.find((item) => item.id === id)?.text.trim() || undefined,
      entryId: this.#entryOf(discussionId, frame, id),
      runIds: told.get(id)?.runIds ?? new Set<string>(),
      // What never was in this discussion cannot be in its messages. Similar words of the person are then about something else.
    })).filter(({ id, entryId }) => reached(id, entryId));
  }

  /** The decisions behind what memory has, because one that is withdrawn does not hold there either. */
  #decisionsOf({ candidates }: MemoryFrame) {
    return candidates.flatMap(({ decisionId }) => (decisionId === undefined ? [] : (this.#host.store.findDecision(decisionId) ?? [])));
  }

  #entryOf(discussionId: string, { candidates }: MemoryFrame, id: string) {
    const item = candidates.find((candidate) => candidate.id === id);
    return (item && this.#host.store.memory.source(discussionId, { id, revision: item.revision })?.entryId) ?? null;
  }
}

type KnowledgeCommand = Exclude<MemoryCommand, { type: "memory.save-settings" | "memory.usage" | "memory.project" | "memory.project-source" | "memory.project-edit" | "memory.add-rule" }>;

interface Told {
  oldest: number;
  runIds: ReadonlySet<string>;
}

/** An old message of the discussion can still have the words from before. */
const correctedIds = ({ candidates }: MemoryFrame, told: ReadonlyMap<string, Told>) => new Set(candidates.filter(({ id, revision }) => (told.get(id)?.oldest ?? revision) < revision).map(({ id }) => id));

/** Decisions go out as such. The refs let a later message say that one of them changed. */
function refsOf(selection: Selection, handedOver: readonly DecisionRecord[]) {
  const items = selection.used.filter(({ use }) => use === "handoff").map(({ item }) => item);
  return new Map([...Map.groupBy(items, (item) => decisionOf(item, handedOver)!.id)].map(([id, same]) => [id, same.map(refOf).join(", ")]));
}

const sourceOf = ({ candidates, excludedIds, family, requestedIds }: MemoryFrame) => ({ candidates, excludedIds: new Set(excludedIds), family: new Set(family), requested: new Set(requestedIds) });

/** The newest version that this session is known to have. */
function sentOf({ sent }: MemoryFrame) {
  const revisions = new Map<string, number>();
  for (const { id, revision } of sent) revisions.set(id, Math.max(revision, revisions.get(id) ?? 0));
  return revisions;
}

/** Excluded here or withdrawn. What the agent was told and memory no longer returns counts as well, because nobody may see it any more. */
function revokedIds({ candidates, excludedIds }: MemoryFrame, told: Iterable<string>): ReadonlySet<string> {
  const known = new Set(candidates.map(({ id }) => id));
  return new Set([...excludedIds, ...candidates.filter(({ state }) => state === "withdrawn").map(({ id }) => id), ...[...told].filter((id) => !known.has(id))]);
}

/** A decision that is excluded here leaves with the knowledge that repeats it. */
function withoutRevoked({ decisions, entries }: { decisions: DecisionRecord[]; entries: Entry[] }, { candidates }: MemoryFrame, revoked: readonly Revoked[]) {
  const ids = new Set(revoked.map(({ id }) => id));
  const gone = new Set(candidates.filter(({ id }) => ids.has(id)).map(({ decisionId }) => decisionId));
  return { decisions: decisions.filter(({ id }) => !gone.has(id)), entries: withhold(entries, revoked) };
}
